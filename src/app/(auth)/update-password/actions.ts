"use server";

import { and, eq, ne } from "drizzle-orm";
import { withService } from "@/lib/db/service";
import { session } from "@/lib/db/schema";
import { checkLimitStrict } from "@/lib/ratelimit";
import { getCurrentSession } from "@/lib/auth/session";
import { passwordSignInAllowed } from "@/lib/auth/server";
import { hashPassword } from "@/lib/auth/password";
import { writeCredentialHash } from "@/lib/auth/credentials";
import { isFreshSignIn, SETUP_FRESH_SESSION_MS } from "@/lib/auth/pin-setup";
import { writeAudit } from "@/lib/members/account-admin";
import { errorMessage } from "@/lib/db/errors";

// /update-password for a SIGNED-IN email account (e.g. an admin who signs in
// by magic link and wants a password). Reset and invitation links do not come
// here: they carry a token and go through Better Auth's /reset-password.

const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;

/**
 * Where a signed-in account must go instead of the password form: a PIN
 * account (its password is the PIN's derived one) goes to "Change my PIN".
 * Visitors with no session, email accounts and admins with a real email stay.
 */
export async function passwordPageRedirect(): Promise<string | null> {
  const current = await getCurrentSession();
  if (!current) return null;
  return (await passwordSignInAllowed(current.user.id)) ? null : "/account/pin";
}

export type SetPasswordResult =
  | { ok: true }
  | { ok: false; code: "not_signed_in" | "pin_account" | "stale_session" | "invalid" | "too_many" | "busy" | "failed" };

/**
 * Set the signed-in account's own password. Needs a session started within
 * 24 hours (the same "signed in recently" rule as switching to a PIN); every
 * other session of the account is signed out afterwards.
 */
export async function setMyPassword(password: unknown): Promise<SetPasswordResult> {
  if (typeof password !== "string" || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    return { ok: false, code: "invalid" };
  }
  const current = await getCurrentSession();
  if (!current) return { ok: false, code: "not_signed_in" };
  const { user, session: mine } = current;

  // A credential write: fails closed like sign-in when Upstash is unreachable.
  const limit = await checkLimitStrict("generic", `set-password:${user.id}`);
  if (limit.unavailable) return { ok: false, code: "busy" };
  if (!limit.success) return { ok: false, code: "too_many" };

  if (!(await passwordSignInAllowed(user.id))) return { ok: false, code: "pin_account" };
  if (!isFreshSignIn(mine.createdAt.toISOString(), Date.now(), SETUP_FRESH_SESSION_MS)) {
    return { ok: false, code: "stale_session" };
  }

  try {
    const hash = await hashPassword(password);
    await withService(user.id, async (tx) => {
      await writeCredentialHash(tx, user.id, hash);
      await tx.delete(session).where(and(eq(session.userId, user.id), ne(session.id, mine.id)));
    });
  } catch (e) {
    console.error("[update-password] failed:", errorMessage(e));
    return { ok: false, code: "failed" };
  }
  await writeAudit({ actorId: user.id, rowId: user.id, operation: "update", before: null, after: { event: "password_set" } });
  return { ok: true };
}
