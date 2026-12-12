// Pure (client- and server-safe) rules for "switch my email account to PIN
// sign-in" and "set a new PIN without the old one". No I/O here, so every rule
// is unit-tested; src/lib/auth/pin-setup-session.ts does the work around them.

import { z } from "zod";
import { newPinIssue, normaliseDigits, pinDobSchema, pinNameSchema, pinSchema } from "@/lib/auth/pin-validation";

/** An email account's session must have started within this long (convert to PIN). */
export const SETUP_FRESH_SESSION_MS = 24 * 60 * 60 * 1000;
/** Setting a new PIN without the old one needs an email-link sign-in this recent. */
export const RECOVER_LINK_WINDOW_MS = 15 * 60 * 1000;

/** Same value as MEMBER_EMAIL_DOMAIN in pin-crypto.ts (that file is server-only; a test keeps them equal). */
export const PLACEHOLDER_EMAIL_DOMAIN = "members.bigfatfamilytree.com.au";

/** Placeholder addresses can't receive mail, so they can never be used to recover an account. */
export function isPlaceholderEmail(email: string | null | undefined): boolean {
  if (!email) return true;
  return email.trim().toLowerCase().endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`);
}

export const hasRealEmail = (email: string | null | undefined): boolean => !isPlaceholderEmail(email);

// ── who may set up a PIN ────────────────────────────────────────────────────

export type SetupMode = "convert" | "recover";
export type SetupDenied = "not_signed_in" | "not_self" | "no_profile" | "no_real_email" | "admin_email_only";
export type SetupVerdict = { ok: true; mode: SetupMode } | { ok: false; reason: SetupDenied };

/**
 * May this caller set up a PIN on this account?
 *  * only the signed-in user, only on their own id (`targetId` must equal the
 *    session user; the server never reads an id from the browser);
 *  * an email account may convert;
 *  * a PIN account may set a new PIN without the old one ("recover") only if it
 *    has a real email, since that is how it proves it is the owner;
 *  * admins and the owner (with a real email) never move to a PIN: they sign in
 *    by email (src/lib/auth/pin-session.ts refuses their PIN too).
 */
export function canSetUpPin(input: {
  sessionUserId: string | null | undefined;
  targetId: string;
  loginMethod: string | null | undefined;
  email: string | null | undefined;
  isAdmin?: boolean;
}): SetupVerdict {
  if (!input.sessionUserId) return { ok: false, reason: "not_signed_in" };
  if (input.sessionUserId !== input.targetId) return { ok: false, reason: "not_self" };
  if (input.isAdmin && hasRealEmail(input.email)) return { ok: false, reason: "admin_email_only" };
  if (input.loginMethod === "email") return { ok: true, mode: "convert" };
  if (input.loginMethod === "pin") {
    return hasRealEmail(input.email) ? { ok: true, mode: "recover" } : { ok: false, reason: "no_real_email" };
  }
  return { ok: false, reason: "no_profile" };
}

// ── session freshness ───────────────────────────────────────────────────────

/** Is an ISO timestamp (the current session's start) no older than `maxAgeMs`? Unknown or future-dated times are not fresh. */
export function isFreshSignIn(lastSignInAt: string | null | undefined, now: number, maxAgeMs: number): boolean {
  if (!lastSignInAt) return false;
  const t = Date.parse(lastSignInAt);
  if (!Number.isFinite(t)) return false;
  const age = now - t;
  return age >= 0 && age <= maxAgeMs;
}

/** How the current session was started (session.auth_method + session.created_at, src/lib/auth/session.ts). */
export type SessionStart = { authMethod: string | null | undefined; createdAt: Date | string | null | undefined };

/** Session start methods that prove control of the account's email (src/lib/auth/server.ts authMethodFor). */
const EMAIL_LINK_METHODS: ReadonlySet<string> = new Set(["magic_link"]);

/**
 * Was this session started by an email sign-in link within the window? A PIN
 * or password sign-in never counts, so a stranger holding a just-unlocked
 * phone cannot skip the old PIN. Unknown or future-dated starts are not recent.
 */
export function hasRecentEmailLinkSignIn(
  session: SessionStart | null | undefined,
  now: number,
  windowMs: number,
): boolean {
  if (!session || typeof session.authMethod !== "string" || !EMAIL_LINK_METHODS.has(session.authMethod)) return false;
  const started = session.createdAt instanceof Date ? session.createdAt.getTime() : Date.parse(String(session.createdAt ?? ""));
  if (!Number.isFinite(started)) return false;
  const age = now - started;
  return age >= 0 && age <= windowMs;
}

// ── form / input ────────────────────────────────────────────────────────────

export const pinSetupSchema = z
  .object({
    firstName: pinNameSchema,
    lastName: pinNameSchema,
    dateOfBirth: pinDobSchema,
    pin: pinSchema,
    pinConfirm: z.string(),
  })
  .superRefine((v, ctx) => {
    const issue = newPinIssue(v.pin, v.dateOfBirth.slice(0, 4));
    if (issue) ctx.addIssue({ code: "custom", path: ["pin"], message: issue });
    else if (v.pin !== normaliseDigits(v.pinConfirm)) ctx.addIssue({ code: "custom", path: ["pinConfirm"], message: "pin_mismatch" });
  });
export type PinSetupInput = z.input<typeof pinSetupSchema>;

/** Prefill for the form: stored first/last name if any, else split full_name at the first space. */
export function splitName(p: {
  first_name?: string | null;
  last_name?: string | null;
  full_name?: string | null;
  display_name?: string | null;
}): { firstName: string; lastName: string } {
  const first = p.first_name?.trim();
  const last = p.last_name?.trim();
  if (first && last) return { firstName: first, lastName: last };
  const full = (p.full_name ?? p.display_name ?? "").replace(/\s+/g, " ").trim();
  if (!full) return { firstName: first ?? "", lastName: last ?? "" };
  const i = full.indexOf(" ");
  if (i < 0) return { firstName: first || full, lastName: last ?? "" };
  return { firstName: first || full.slice(0, i), lastName: last || full.slice(i + 1) };
}

// ── /update-password ────────────────────────────────────────────────────────

type Json = Record<string, unknown>;

/**
 * Where /update-password must send a signed-in account instead of showing the
 * "set an email password" form. A PIN account signs in with its PIN, and a new
 * email password would silently replace the PIN-derived one, so it goes to
 * "Change my PIN". Email accounts (and visitors with no session) stay, and so
 * do admins with a real email: they sign in by email, never by PIN
 * (src/lib/auth/pin-session.ts), so a password is exactly what they need.
 */
export function updatePasswordRedirect(
  appMetadata: Json | null | undefined,
  account?: { email?: string | null; isAdmin?: boolean },
): string | null {
  if (appMetadata?.login !== "pin") return null;
  return account?.isAdmin && hasRealEmail(account.email) ? null : "/account/pin";
}
