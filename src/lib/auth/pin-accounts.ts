import "server-only";
import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { env } from "@/lib/env";
import { withService, type Tx } from "@/lib/db/service";
import { account, profiles, session, user } from "@/lib/db/schema";
import { errorMessage, pgError } from "@/lib/db/errors";
import { getAuth, runAsPinSignIn } from "@/lib/auth/server";
import { hashPassword, verifyStoredPassword } from "@/lib/auth/password";
import { credentialOf, writeCredentialHash } from "@/lib/auth/credentials";
import { derivePinPassword, memberEmail } from "@/lib/auth/pin-crypto";
import { isDuplicateIdentityError } from "@/lib/auth/pin-validation";
import type { PinCandidate } from "@/lib/auth/pin-resolve";

// The database and credential half of PIN sign-in, join and PIN changes
// (lib/auth/pin-session.ts and pin-setup-session.ts hold the rules). Every
// query here runs as app_service through withService: these lookups happen
// before a session exists (or on Better Auth's own tables), exactly the reasons
// the service role was used for them before.
//
// The derived-password model is unchanged: a PIN account's password is
//   base64url(HMAC-SHA256("bff-pin:" + key, userId + ":" + pin))
// New passwords use key = APP_HMAC_SECRET. Passwords set before the move from
// Supabase used the old service-role key (PIN_PEPPER_LEGACY); those still
// verify, and the first successful sign-in rewrites them with the new key, so
// nobody has to choose a new PIN.

/** Used when no account matches, so the work done is the same either way. */
export const DUMMY_ID = "00000000-0000-4000-8000-000000000000";

const newPassword = (userId: string, pin: string) => derivePinPassword(userId, pin, env().APP_HMAC_SECRET);
const legacyPassword = (userId: string, pin: string) => derivePinPassword(userId, pin, env().PIN_PEPPER_LEGACY);

/** A scrypt hash nobody can match; the "no account" path verifies against it so it costs the same. */
let dummyHash: Promise<string> | null = null;
const dummy = () => (dummyHash ??= hashPassword(`no-account:${randomUUID()}`));

// ── reads ────────────────────────────────────────────────────────────────────

/** The PIN account with this identity, or null. */
export async function findPinProfileId(nameKey: string, dateOfBirth: string): Promise<string | null> {
  const [row] = await withService(null, (tx) =>
    tx
      .select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.name_key, nameKey), eq(profiles.date_of_birth, dateOfBirth), eq(profiles.login_method, "pin")))
      .limit(1),
  );
  return row?.id ?? null;
}

/** Every PIN account's identity (a few hundred rows at most). Null when the database could not be read. */
export async function listPinCandidates(): Promise<PinCandidate[] | null> {
  try {
    const rows = await withService(null, (tx) =>
      tx
        .select({ id: profiles.id, first_name: profiles.first_name, name_key: profiles.name_key, date_of_birth: profiles.date_of_birth })
        .from(profiles)
        .where(eq(profiles.login_method, "pin")),
    );
    return rows as PinCandidate[];
  } catch (e) {
    console.error("[pin] could not list PIN accounts:", errorMessage(e));
    return null;
  }
}

/** The address an account signs in with (its real email or the generated member address), or null. */
export async function accountEmail(userId: string): Promise<string | null> {
  const [row] = await withService(null, (tx) => tx.select({ email: user.email }).from(user).where(eq(user.id, userId)).limit(1));
  return row?.email ?? null;
}

/** Role flags of one profile. Throws when they can't be read (callers then try no PIN). */
export async function readRoleFlags(userId: string): Promise<{ role: string; is_super_admin: boolean } | null> {
  const [row] = await withService(null, (tx) =>
    tx
      .select({ role: profiles.role, is_super_admin: profiles.is_super_admin })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1),
  );
  return row ?? null;
}

/** The profile's login method ("pin" / "email"), or null when there is no profile. */
export async function readLoginMethod(userId: string): Promise<string | null> {
  const [row] = await withService(null, (tx) =>
    tx.select({ login_method: profiles.login_method }).from(profiles).where(eq(profiles.id, userId)).limit(1),
  );
  return row?.login_method ?? null;
}

// ── the credential ───────────────────────────────────────────────────────────

/**
 * The work a "no account" answer costs: the same two verifications (current,
 * then legacy derivation) that an existing account with a wrong PIN costs, so
 * a cold path can't reveal that a name + birthday exists.
 */
async function noAccountCheck(userId: string, pin: string): Promise<"wrong"> {
  const hash = await dummy();
  await verifyStoredPassword({ hash, password: newPassword(userId, pin) });
  await verifyStoredPassword({ hash, password: legacyPassword(userId, pin) });
  return "wrong";
}

/**
 * Does this PIN match the account's stored password? "current" for the
 * APP_HMAC_SECRET derivation, "legacy" for the pre-migration one, "wrong"
 * otherwise. The DUMMY_ID (no account, or an admin) is always "wrong", after
 * the same credential read (which finds nothing) and the same two hash checks
 * as a real account's wrong PIN. Throws only when the database can't be read.
 */
export async function checkPin(userId: string, pin: string): Promise<"current" | "legacy" | "wrong"> {
  const [row] = await withService(null, (tx) =>
    tx.select({ password: account.password }).from(account).where(credentialOf(userId)).limit(1),
  );
  const hash = userId === DUMMY_ID ? null : row?.password;
  if (!hash) return noAccountCheck(userId, pin);
  if (await verifyStoredPassword({ hash, password: newPassword(userId, pin) })) return "current";
  if (await verifyStoredPassword({ hash, password: legacyPassword(userId, pin) })) return "legacy";
  return "wrong";
}

/** Store scrypt(new derivation of `pin`) as the account's password (creating the credential if missing). */
export async function writePinPassword(userId: string, pin: string, tx?: Tx): Promise<void> {
  const hash = await hashPassword(newPassword(userId, pin));
  if (tx) await writeCredentialHash(tx, userId, hash);
  else await withService(userId, (t) => writeCredentialHash(t, userId, hash));
}

/**
 * Start a Better Auth session for a PIN account whose PIN was just checked
 * (sets the session cookie through nextCookies; the session is marked "pin").
 * `password` is the derivation that the stored hash currently matches.
 */
async function startSession(email: string, password: string): Promise<boolean> {
  try {
    // The incoming request's headers: its IP and user agent go on the session row.
    const requestHeaders = await headers();
    await runAsPinSignIn(() =>
      getAuth().api.signInEmail({ body: { email, password, rememberMe: true }, headers: requestHeaders }),
    );
    return true;
  } catch (e) {
    console.error("[pin] could not start the session:", e instanceof Error ? e.message : e);
    return false;
  }
}

/**
 * The PIN attempt itself: check the PIN, move a legacy password to the new
 * derivation, then start the session. "busy" when something other than the
 * PIN failed (database, session), so the caller can say "try again shortly".
 */
export async function signInPinAccount(userId: string, email: string, pin: string): Promise<"ok" | "wrong" | "busy"> {
  let result: "current" | "legacy" | "wrong";
  try {
    result = await checkPin(userId, pin);
  } catch (e) {
    console.error("[pin] could not check the PIN:", errorMessage(e));
    return "busy";
  }
  if (result === "wrong") return "wrong";

  let password = result === "current" ? newPassword(userId, pin) : legacyPassword(userId, pin);
  if (result === "legacy") {
    try {
      await writePinPassword(userId, pin);
      password = newPassword(userId, pin);
    } catch (e) {
      // Still signs in with the old derivation; the move is retried next time.
      console.error("[pin] could not re-derive the PIN password:", errorMessage(e));
    }
  }
  return (await startSession(email, password)) ? "ok" : "busy";
}

/** Sign a just-created (or just-changed) PIN account in with its new-derivation password. */
export async function startPinSession(userId: string, email: string, pin: string): Promise<boolean> {
  return startSession(email, newPassword(userId, pin));
}

// ── writes ───────────────────────────────────────────────────────────────────

/** profiles.pin_must_change (an admin reset sets it; the member's own new PIN clears it). */
export async function setPinMustChange(userId: string, value: boolean, actorId: string = userId): Promise<void> {
  await withService(actorId, (tx) => tx.update(profiles).set({ pin_must_change: value }).where(eq(profiles.id, userId)));
}

/**
 * Sign the account out everywhere, in the caller's transaction (the one that
 * writes the new credential, so a failure leaves both the PIN and the sessions
 * as they were). `keepSessionId` is the member's own current session, which
 * survives a change they made themselves; null ends every session (an admin
 * reset). Mirrors setMyPassword in app/(auth)/update-password/actions.ts.
 */
async function endSessions(tx: Tx, userId: string, keepSessionId: string | null): Promise<void> {
  await tx
    .delete(session)
    .where(keepSessionId ? and(eq(session.userId, userId), ne(session.id, keepSessionId)) : eq(session.userId, userId));
}

/**
 * A new PIN chosen by its owner: password + flag in one transaction, which also
 * signs out every OTHER session of the account (`currentSessionId` stays).
 */
export async function replaceOwnPin(userId: string, pin: string, currentSessionId: string): Promise<void> {
  await withService(userId, async (tx) => {
    await writePinPassword(userId, pin, tx);
    await tx.update(profiles).set({ pin_must_change: false }).where(eq(profiles.id, userId));
    await endSessions(tx, userId, currentSessionId);
  });
}

/** The member an admin is resetting the PIN of (null when the row is gone). */
export async function readPinResetTarget(profileId: string) {
  const [row] = await withService(null, (tx) =>
    tx
      .select({
        id: profiles.id,
        role: profiles.role,
        is_super_admin: profiles.is_super_admin,
        login_method: profiles.login_method,
        full_name: profiles.full_name,
        name_key: profiles.name_key,
        date_of_birth: profiles.date_of_birth,
      })
      .from(profiles)
      .where(eq(profiles.id, profileId))
      .limit(1),
  );
  return row ?? null;
}

/**
 * An admin's reset: the temporary PIN's password + "must change" in one
 * transaction, which also ends EVERY session of that member (whoever knew the
 * old PIN is signed out on every device).
 */
export async function resetPinByAdmin(actorId: string, targetId: string, pin: string): Promise<void> {
  await withService(actorId, async (tx) => {
    await writePinPassword(targetId, pin, tx);
    await tx.update(profiles).set({ pin_must_change: true }).where(eq(profiles.id, targetId));
    await endSessions(tx, targetId, null);
  });
}

/** Keep a birthday given at sign-in. "duplicate" if another account already has this name + birthday. */
export async function saveBirthdayIfMissing(profileId: string, dateOfBirth: string): Promise<"saved" | "skipped" | "duplicate"> {
  try {
    const rows = await withService(profileId, (tx) =>
      tx
        .update(profiles)
        .set({ date_of_birth: dateOfBirth })
        .where(and(eq(profiles.id, profileId), isNull(profiles.date_of_birth)))
        .returning({ id: profiles.id }),
    );
    return rows.length > 0 ? "saved" : "skipped";
  } catch (e) {
    if (isDuplicateIdentityError(pgError(e))) return "duplicate";
    throw e;
  }
}

/** Is this identity (name + birthday) already some other PIN account's username? */
export async function pinIdentityTaken(nameKey: string, dateOfBirth: string, exceptId: string): Promise<boolean> {
  const rows = await withService(null, (tx) =>
    tx
      .select({ id: profiles.id })
      .from(profiles)
      .where(
        and(
          eq(profiles.name_key, nameKey),
          eq(profiles.date_of_birth, dateOfBirth),
          eq(profiles.login_method, "pin"),
          ne(profiles.id, exceptId),
        ),
      )
      .limit(1),
  );
  return rows.length > 0;
}

export type CreatePinMemberResult = { ok: true; userId: string; email: string } | { ok: false; reason: "duplicate" | "failed" };

/**
 * A new PIN account from the family-PIN join: the user, its credential (the
 * PIN's new derivation) and the profile (public.create_member_profile) in ONE
 * transaction, so a lost race on the same name + birthday leaves nothing behind.
 */
export async function createPinMember(input: {
  firstName: string;
  dateOfBirth: string | null;
  nameKey: string;
  pin: string;
}): Promise<CreatePinMemberResult> {
  const userId = randomUUID();
  const email = memberEmail();
  const hash = await hashPassword(newPassword(userId, input.pin));
  try {
    await withService(userId, async (tx) => {
      await tx.insert(user).values({ id: userId, name: input.firstName, email, emailVerified: true });
      await tx.insert(account).values({ id: randomUUID(), userId, accountId: userId, providerId: "credential", password: hash });
      await tx.execute(
        sql`select public.create_member_profile(${userId}::uuid, ${email}, 'pin', ${input.firstName}, ${null}, ${input.firstName}, ${input.firstName}, ${input.dateOfBirth}, ${input.nameKey})`,
      );
    });
    return { ok: true, userId, email };
  } catch (e) {
    if (isDuplicateIdentityError(pgError(e))) return { ok: false, reason: "duplicate" };
    console.error("[pin-join] could not create the account:", errorMessage(e));
    return { ok: false, reason: "failed" };
  }
}

export type SetupProfile = {
  id: string;
  role: string | null;
  is_super_admin: boolean | null;
  login_method: string | null;
  first_name: string | null;
  last_name: string | null;
  full_name: string | null;
  display_name: string | null;
  name_key: string | null;
  date_of_birth: string | null;
};

export async function readSetupProfile(userId: string): Promise<SetupProfile | null> {
  const [row] = await withService(null, (tx) =>
    tx
      .select({
        id: profiles.id,
        role: profiles.role,
        is_super_admin: profiles.is_super_admin,
        login_method: profiles.login_method,
        first_name: profiles.first_name,
        last_name: profiles.last_name,
        full_name: profiles.full_name,
        display_name: profiles.display_name,
        name_key: profiles.name_key,
        date_of_birth: profiles.date_of_birth,
      })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1),
  );
  return row ?? null;
}

/**
 * Switch an email account to PIN sign-in: the profile's identity, the
 * credential (PIN derivation) and the account name in ONE transaction, which
 * also signs out every OTHER session of the account (`currentSessionId`
 * stays). Nothing changes unless the profile is still an email account. The
 * unique index decides a duplicate race.
 */
export async function convertToPin(
  userId: string,
  identity: { firstName: string; lastName: string; nameKey: string; dateOfBirth: string },
  pin: string,
  currentSessionId: string,
): Promise<"ok" | "duplicate" | "not_email"> {
  try {
    return await withService(userId, async (tx) => {
      const updated = await tx
        .update(profiles)
        .set({
          login_method: "pin",
          first_name: identity.firstName,
          last_name: identity.lastName,
          name_key: identity.nameKey,
          date_of_birth: identity.dateOfBirth,
          pin_must_change: false,
        })
        .where(and(eq(profiles.id, userId), eq(profiles.login_method, "email")))
        .returning({ id: profiles.id });
      if (updated.length !== 1) return "not_email" as const;
      await writePinPassword(userId, pin, tx);
      await tx
        .update(user)
        .set({ name: `${identity.firstName} ${identity.lastName}`, updatedAt: new Date() })
        .where(eq(user.id, userId));
      await endSessions(tx, userId, currentSessionId);
      return "ok" as const;
    });
  } catch (e) {
    if (isDuplicateIdentityError(pgError(e))) return "duplicate";
    throw e;
  }
}
