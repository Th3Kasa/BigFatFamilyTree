import "server-only";
import { checkLimit } from "@/lib/ratelimit";
import { writeAudit } from "@/lib/members/account-admin";
import { getCurrentSession } from "@/lib/auth/session";
import { convertToPin, pinIdentityTaken, readSetupProfile, replaceOwnPin, type SetupProfile } from "@/lib/auth/pin-accounts";
import { revokeDevices } from "@/lib/auth/pin-device-store";
import { clearPinLockout, pinAccountLockId, pinUserLockId, type PinResult } from "@/lib/auth/pin-session";
import { firstIssueCode, makeNameKey, pinMessage, type Lang, type PinMessageCode } from "@/lib/auth/pin-validation";
import {
  canSetUpPin,
  hasRecentEmailLinkSignIn,
  isFreshSignIn,
  pinSetupSchema,
  RECOVER_LINK_WINDOW_MS,
  SETUP_FRESH_SESSION_MS,
  type PinSetupInput,
} from "@/lib/auth/pin-setup";

// Switch an email account to PIN sign-in, or set a new PIN without the old one.
// Server-only. The account being changed is ALWAYS the signed-in user's own id,
// read from the verified session, never from the request.
//
// Re-authentication (chosen: a fresh session, not the email password):
//  * converting: the session must have started within 24 hours. Many email
//    accounts (admins signing in by magic link) have no password at all, so
//    "type your password" cannot be the check; "signed in recently" works for
//    everyone and a stale session is told to sign in again with an email link.
//  * setting a PIN without the old one: the session must have been started by an
//    email link (magic link) within 15 minutes. A PIN sign-in does not count, so
//    a stranger on a just-unlocked phone can't skip the old PIN.

const fail = (code: PinMessageCode, lang: Lang): PinResult => ({ ok: false, code, error: pinMessage(code, lang) });

export async function setUpOwnPin(raw: PinSetupInput, lang: Lang): Promise<PinResult> {
  const parsed = pinSetupSchema.safeParse(raw);
  if (!parsed.success) return fail(firstIssueCode(parsed.error), lang);
  const input = parsed.data;

  const current = await getCurrentSession();
  if (!current) return fail("not_signed_in", lang);
  const { user, session } = current;

  const limit = await checkLimit("generic", `setup-pin:${user.id}`);
  if (!limit.success) return fail("busy", lang);

  let profile: SetupProfile | null;
  try {
    profile = await readSetupProfile(user.id);
  } catch (e) {
    console.error("[pin-setup] could not read the profile:", e instanceof Error ? e.message : e);
    return fail("failed", lang);
  }
  if (!profile) return fail("not_allowed", lang);

  const verdict = canSetUpPin({
    sessionUserId: user.id,
    targetId: profile.id,
    loginMethod: profile.login_method,
    email: user.email,
    isAdmin: profile.role === "admin" || !!profile.is_super_admin,
  });
  if (!verdict.ok) return fail("not_allowed", lang);
  const mode = verdict.mode;

  // Fresh-session checks.
  const now = Date.now();
  if (mode === "convert") {
    if (!isFreshSignIn(session.createdAt.toISOString(), now, SETUP_FRESH_SESSION_MS)) return fail("stale_session", lang);
  } else if (!hasRecentEmailLinkSignIn(session, now, RECOVER_LINK_WINDOW_MS)) {
    return fail("link_required", lang);
  }

  // The username. Converting takes what was typed; a PIN account that only
  // forgot its PIN keeps the name and birthday it already has.
  let firstName = input.firstName;
  let lastName = input.lastName;
  let dateOfBirth = input.dateOfBirth;
  let nameKey = makeNameKey(firstName, lastName);
  if (mode === "recover") {
    if (!profile.first_name || !profile.last_name || !profile.date_of_birth || !profile.name_key) {
      return fail("failed", lang);
    }
    firstName = profile.first_name;
    lastName = profile.last_name;
    dateOfBirth = profile.date_of_birth;
    nameKey = profile.name_key;
  }

  // ── Recover: the account is already a PIN account; only the password changes
  // (with pin_must_change cleared and every OTHER session signed out in the
  // same transaction; this session stays).
  if (mode === "recover") {
    try {
      await replaceOwnPin(user.id, input.pin, session.id);
    } catch (e) {
      console.error("[pin-setup] recover: password update failed:", e instanceof Error ? e.message : e);
      return fail("failed", lang);
    }
    await finish(user.id, nameKey, dateOfBirth, "pin_set_via_email_link");
    return { ok: true, redirectTo: "/" };
  }

  try {
    if (await pinIdentityTaken(nameKey, dateOfBirth, user.id)) return fail("duplicate", lang);
  } catch (e) {
    console.error("[pin-setup] duplicate check failed:", e instanceof Error ? e.message : e);
    return fail("failed", lang);
  }

  // ── Convert: profile identity + credential + account name (and the end of
  // every OTHER session) in one transaction, so a failure (or a duplicate race
  // lost to the unique index) changes nothing. The real email is untouched.
  let converted: Awaited<ReturnType<typeof convertToPin>>;
  try {
    converted = await convertToPin(user.id, { firstName, lastName, nameKey, dateOfBirth }, input.pin, session.id);
  } catch (e) {
    console.error("[pin-setup] convert failed:", e instanceof Error ? e.message : e);
    return fail("failed", lang);
  }
  if (converted === "duplicate") return fail("duplicate", lang);
  if (converted === "not_email") {
    console.error("[pin-setup] convert: no email profile row updated");
    return fail("failed", lang);
  }

  await finish(user.id, nameKey, dateOfBirth, "pin_set_up_from_email");
  return { ok: true, redirectTo: "/" };
}

/** Clear tries for this identity, forget remembered devices, and write the audit entry (never the PIN). */
async function finish(userId: string, nameKey: string, dateOfBirth: string, event: string): Promise<void> {
  await Promise.all([clearPinLockout(pinAccountLockId(nameKey, dateOfBirth)), clearPinLockout(pinUserLockId(userId))]);
  // A new PIN means every device that remembered the old one starts again.
  await revokeDevices(userId, userId, "pin_set_up_from_email");
  await writeAudit({
    actorId: userId,
    rowId: userId,
    operation: "update",
    before: null,
    after: { event },
  });
}
