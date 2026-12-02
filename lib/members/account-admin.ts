import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { withService } from "@/lib/db/service";
import { withUser } from "@/lib/db/client";
import { auditLog, profiles, user, verification } from "@/lib/db/schema";
import { errorMessage, isUniqueViolation } from "@/lib/db/errors";
import { authContext } from "@/lib/auth/server";
import { sendAuthEmail } from "@/lib/auth/emails";
import { isPlaceholderEmail } from "@/lib/auth/pin-setup";
import type { MemberRole } from "./types";

// Member account administration on Better Auth's tables, as app_service.
// Server-only: the module cannot be imported from a client component. Callers
// must already have verified the super admin (getSuperAdminContext) before
// calling anything here (writeAudit excepted: every server path uses it).

export const DEFAULT_SITE_URL = "https://www.bigfatfamilytree.com.au";

/** How long an invitation link works (the email says 24 hours). */
export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Can this account be made an admin? Admins sign in by email (a 4-digit PIN is
 * too weak for an admin, lib/auth/pin-session.ts), so it needs a real email to
 * send a sign-in link to. False if the account can't be read. Every path that
 * makes an admin calls this.
 */
export async function canBecomeAdmin(profileId: string): Promise<boolean> {
  try {
    const [row] = await withService(null, (tx) =>
      tx.select({ email: user.email }).from(user).where(eq(user.id, profileId)).limit(1),
    );
    return !!row && !isPlaceholderEmail(row.email);
  } catch {
    return false;
  }
}

export const NEEDS_EMAIL_FOR_ADMIN = {
  en: "Admins sign in with email, and this member only has a PIN. Ask them to add an email to their account first.",
  ar: "يدخل المشرفون بالبريد الإلكتروني، وهذا العضو لديه رمز سري فقط. اطلب منه إضافة بريد إلى حسابه أولًا.",
};

/**
 * Where an invitation lands: /update-password on this site, where the invitee
 * chooses a password. Never derived from request headers (a forged Host header
 * must not be able to point an invitation at another site).
 */
export function inviteRedirectUrl(): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  const base = configured && /^https?:\/\//.test(configured) ? configured : DEFAULT_SITE_URL;
  return `${base.replace(/\/+$/, "")}/update-password`;
}

/**
 * The emailed link: Better Auth's reset endpoint on the same site checks the
 * token and forwards to the landing path with ?token=... (lib/auth/server.ts
 * refuses it for PIN accounts).
 */
export function inviteLink(redirectTo: string, token: string): string {
  const landing = new URL(redirectTo);
  const link = new URL(`/api/auth/reset-password/${encodeURIComponent(token)}`, landing.origin);
  link.searchParams.set("callbackURL", landing.pathname);
  return link.toString();
}

export type InviteResult =
  | { ok: true; profileId: string; setupWarning?: "profile" | "person" }
  | { ok: false; reason: "exists"; profileId: string | null }
  | { ok: false; reason: "failed"; detail?: string };

/** Is there already an account (or a profile) for this address? Emails are stored lower-case (as Better Auth does). */
async function existingProfileId(email: string): Promise<string | null> {
  const lower = email.toLowerCase();
  return withService(null, async (tx) => {
    const [account] = await tx.select({ id: user.id }).from(user).where(eq(user.email, lower)).limit(1);
    if (account) return account.id;
    const [profile] = await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.email, lower)).limit(1);
    return profile?.id ?? null;
  });
}

/**
 * Invite by email: a Better Auth user with NO password, its profile
 * (public.create_member_profile) with the role and approval, all in one
 * transaction; then a 24-hour set-password link by email. If the email can't
 * be sent the account is removed again, so a retry starts clean.
 */
export async function inviteAccount(input: {
  adminId: string;
  email: string;
  fullName: string;
  dateOfBirth: string | null;
  role: MemberRole;
  approveNow: boolean;
  personId: string | null;
  redirectTo: string;
}): Promise<InviteResult> {
  const email = input.email.trim().toLowerCase();
  try {
    const existing = await existingProfileId(email);
    if (existing) return { ok: false, reason: "exists", profileId: existing };
  } catch (e) {
    return { ok: false, reason: "failed", detail: errorMessage(e) };
  }

  const profileId = randomUUID();
  const approve = input.approveNow || input.role === "admin";
  try {
    await withService(input.adminId, async (tx) => {
      await tx.insert(user).values({ id: profileId, name: input.fullName, email, emailVerified: false });
      await tx.execute(
        sql`select public.create_member_profile(${profileId}::uuid, ${email}, ${null}, ${null}, ${null}, ${input.fullName}, ${input.fullName}, ${input.dateOfBirth}, ${null})`,
      );
      // app_service is a backend role, so the profiles guard lets these through.
      await tx
        .update(profiles)
        .set({
          role: input.role,
          ...(approve ? { approved_at: new Date().toISOString(), approved_by: input.adminId } : {}),
        })
        .where(eq(profiles.id, profileId));
    });
  } catch (e) {
    if (isUniqueViolation(e)) return { ok: false, reason: "exists", profileId: await existingProfileId(email).catch(() => null) };
    return { ok: false, reason: "failed", detail: errorMessage(e) };
  }

  const token = randomBytes(32).toString("base64url");
  const identifier = `reset-password:${token}`;
  try {
    const ctx = await authContext();
    await ctx.internalAdapter.createVerificationValue({
      identifier,
      value: profileId,
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
    });
    await sendAuthEmail(email, "invite", inviteLink(input.redirectTo, token));
  } catch (e) {
    // Nothing half-made stays behind: the user (profile cascades) and the token go.
    await withService(input.adminId, async (tx) => {
      await tx.delete(verification).where(eq(verification.identifier, identifier));
      await tx.delete(user).where(eq(user.id, profileId));
    }).catch((cleanupErr: unknown) => console.error("[invite] cleanup failed:", errorMessage(cleanupErr)));
    return { ok: false, reason: "failed", detail: errorMessage(e) };
  }

  let setupWarning: "person" | undefined;
  if (input.personId) {
    try {
      await withService(input.adminId, (tx) =>
        tx.update(profiles).set({ person_id: input.personId }).where(eq(profiles.id, profileId)),
      );
    } catch (e) {
      console.error("[invite] could not link the person:", errorMessage(e));
      setupWarning = "person";
    }
  }

  await writeAudit({
    actorId: input.adminId,
    rowId: profileId,
    operation: "insert",
    before: null,
    after: { full_name: input.fullName, role: input.role, approved: input.approveNow, invited: true },
  });
  return setupWarning ? { ok: true, profileId, setupWarning } : { ok: true, profileId };
}

/** Audit rows normally come from triggers (actor = the signed-in user). app_service changes need an explicit one. */
export async function writeAudit(entry: {
  actorId: string;
  rowId: string | null;
  /** Defaults to "profiles". PIN events never put a PIN in before/after. */
  tableName?: string;
  operation: "insert" | "update" | "delete";
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}): Promise<void> {
  try {
    await withService(entry.actorId, (tx) =>
      tx.insert(auditLog).values({
        actor_id: entry.actorId,
        table_name: entry.tableName ?? "profiles",
        row_id: entry.rowId,
        operation: entry.operation,
        before: entry.before,
        after: entry.after,
      }),
    );
  } catch (e) {
    console.error("[audit] could not write entry:", e instanceof Error ? e.message : e);
  }
}

/**
 * Delete the account (Better Auth: sessions, credentials, user); the profile,
 * link requests, suggestions and remembered devices cascade. The person in the
 * tree is untouched (only the link to it goes away).
 */
export async function deleteAccount(input: {
  adminId: string;
  profileId: string;
  snapshot: Record<string, unknown>;
}): Promise<{ ok: true } | { ok: false; detail?: string }> {
  // Write the audit entry first: the actor's profile still exists, and a failed
  // delete leaves an honest "attempted" trail rather than nothing.
  await writeAudit({
    actorId: input.adminId,
    rowId: input.profileId,
    operation: "delete",
    before: input.snapshot,
    after: null,
  });
  try {
    const ctx = await authContext();
    await ctx.internalAdapter.deleteUser(input.profileId);
    return { ok: true };
  } catch (e) {
    return { ok: false, detail: errorMessage(e) };
  }
}

export type MemberAuthStatus = { id: string; email: string | null; email_confirmed_at: string | null; last_sign_in_at: string | null };

const isoOrNull = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null);

/**
 * Email confirmation and last sign-in for every account, for the members page.
 * Runs as the viewer: admin_member_auth_status() returns rows only to admins.
 */
export async function memberAuthStatus(viewerId: string): Promise<MemberAuthStatus[]> {
  const res = await withUser(viewerId, (tx) => tx.execute(sql`select * from public.admin_member_auth_status()`));
  return (res.rows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    email: typeof r.email === "string" ? r.email : null,
    email_confirmed_at: isoOrNull(r.email_confirmed_at),
    last_sign_in_at: isoOrNull(r.last_sign_in_at),
  }));
}
