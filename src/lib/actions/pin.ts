"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getLang } from "@/lib/lang/server";
import { checkLimitStrict } from "@/lib/ratelimit";
import { getAdminContext, getSuperAdminContext } from "@/lib/members/auth";
import { writeAudit } from "@/lib/members/account-admin";
import { callerOf, canActOn } from "@/lib/members/permissions";
import { rotateFamilyPin } from "@/lib/auth/family-pin";
import { generateTempPin } from "@/lib/auth/pin-crypto";
import { readPinResetTarget, resetPinByAdmin } from "@/lib/auth/pin-accounts";
import {
  changeOwnPin,
  checkFamilyPinForJoin,
  checkJoinFirstName,
  clearPinLockout,
  joinWithPin,
  pinAccountLockId,
  signInWithDevice,
  signInWithPin,
  type JoinStepResult,
  type PinResult,
} from "@/lib/auth/pin-session";
import { forgetCurrentDevice, revokeDevices } from "@/lib/auth/pin-device-store";
import { setUpOwnPin } from "@/lib/auth/pin-setup-session";
import type { PinSetupInput } from "@/lib/auth/pin-setup";
import { pinMessage, type ChangePinInput, type PinJoinInput, type PinSignInInput } from "@/lib/auth/pin-validation";
import type { MemberActionResult } from "@/lib/members/types";

// Thin server-action wrappers. The real work (and every rule) lives in
// src/lib/auth/pin-session.ts and is re-checked there; admin actions re-check the
// caller's role from the database on every call.

export async function pinSignInAction(input: PinSignInInput): Promise<PinResult> {
  return signInWithPin(input, await getLang());
}

/** Returning device: the member is resolved from the httpOnly device cookie; only the PIN comes from the browser. */
export async function pinDeviceSignInAction(pin: string): Promise<PinResult> {
  return signInWithDevice(typeof pin === "string" ? pin : "", await getLang());
}

/** "Not you?" (and a stale cookie): forget this device, i.e. delete its row and clear the cookie. */
export async function forgetThisDeviceAction(): Promise<void> {
  await forgetCurrentDevice();
}

/** Join, step 1: the family PIN. A right answer returns a 30-minute ticket for the next steps. */
export async function checkFamilyPinAction(familyPin: string): Promise<JoinStepResult<{ ticket: string }>> {
  return checkFamilyPinForJoin(typeof familyPin === "string" ? familyPin : "", await getLang());
}

/** Join, step 2: does this first name need a birthday to be told apart? */
export async function checkJoinFirstNameAction(input: { ticket: string; firstName: string }): Promise<JoinStepResult<{ needBirthday: boolean }>> {
  return checkJoinFirstName({ ticket: input?.ticket, firstName: input?.firstName }, await getLang());
}

export async function pinJoinAction(input: PinJoinInput): Promise<PinResult> {
  return joinWithPin(input, await getLang());
}

export async function changeMyPinAction(input: ChangePinInput): Promise<PinResult> {
  return changeOwnPin(input, await getLang());
}

/** Switch the signed-in email account to PIN sign-in (or set a new PIN after an email-link sign-in). Always acts on the caller's own account. */
export async function setUpMyPinAction(input: PinSetupInput): Promise<PinResult> {
  return setUpOwnPin(input, await getLang());
}

const profileIdSchema = z.object({ profileId: z.string().uuid() });

/** A new random 4-digit PIN for a PIN-login member, shown ONCE to the admin. */
export async function resetMemberPin(input: { profileId: string }): Promise<MemberActionResult<{ pin: string }>> {
  const lang = await getLang();
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const parsed = profileIdSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("Something went wrong. Please try again.", "حدث خطأ ما. حاول مرة أخرى.") };

  const ctx = await getAdminContext();
  if (!ctx) return { ok: false, error: t("Only admins can do this.", "هذا الإجراء للمشرفين فقط.") };
  // A credential write: fails closed like PIN sign-in when Upstash is unreachable.
  const limit = await checkLimitStrict("generic", `reset-pin:${ctx.userId}`);
  if (limit.unavailable) return { ok: false, error: pinMessage("busy", lang) };
  if (!limit.success) return { ok: false, error: t("Too many requests. Please wait a moment.", "طلبات كثيرة. انتظر قليلًا.") };

  let target: Awaited<ReturnType<typeof readPinResetTarget>>;
  try {
    target = await readPinResetTarget(parsed.data.profileId);
  } catch (e) {
    console.error("[reset-pin] could not read the member:", e instanceof Error ? e.message : e);
    return { ok: false, error: t("Couldn't reset the PIN. Please try again.", "تعذّرت إعادة تعيين الرمز. حاول مرة أخرى.") };
  }
  if (!target) return { ok: false, error: t("That member no longer exists.", "هذا العضو لم يعد موجودًا.") };

  const verdict = canActOn(callerOf({ role: "admin", is_super_admin: ctx.isSuperAdmin }), ctx.userId, "reset_pin", {
    id: target.id,
    role: target.role,
    isSuperAdmin: !!target.is_super_admin,
    loginMethod: target.login_method === "pin" || target.login_method === "email" ? target.login_method : undefined,
  });
  if (!verdict.ok) {
    const error =
      verdict.reason === "not_pin"
        ? t("This member signs in with email, so there is no PIN to reset.", "يسجّل هذا العضو الدخول بالبريد، فلا يوجد رمز لإعادة تعيينه.")
        : verdict.reason === "self"
          ? t("Use \"Change my PIN\" in your account menu.", "استخدم «غيّر رمزي السري» من قائمة حسابك.")
          : t("Only the owner can reset an admin's PIN.", "المالك وحده يستطيع إعادة تعيين رمز مشرف.");
    return { ok: false, error };
  }

  const pin = generateTempPin();
  try {
    // The new PIN's password (new derivation), pin_must_change and the end of
    // EVERY session of that member, in one transaction.
    await resetPinByAdmin(ctx.userId, target.id, pin);
  } catch (e) {
    console.error("[reset-pin] update failed:", e instanceof Error ? e.message : e);
    return { ok: false, error: t("Couldn't reset the PIN. Please try again.", "تعذّرت إعادة تعيين الرمز. حاول مرة أخرى.") };
  }
  // Devices that remembered the old PIN start again.
  await revokeDevices(ctx.userId, target.id, "pin_reset_by_admin");
  // A reset also clears any lockout on that account (15-minute and 24-hour).
  if (target.name_key) {
    await clearPinLockout(pinAccountLockId(target.name_key, target.date_of_birth));
  }
  await writeAudit({
    actorId: ctx.userId,
    rowId: target.id,
    operation: "update",
    before: null,
    after: { event: "pin_reset_by_admin", for: target.full_name ?? null },
  });
  revalidatePath("/admin/members");
  return { ok: true, data: { pin } };
}

/** Owner only: a fresh family PIN. The old one stops working for NEW joins; members are unaffected. */
export async function makeNewFamilyPin(): Promise<MemberActionResult<{ pin: string }>> {
  const lang = await getLang();
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const ctx = await getSuperAdminContext();
  if (!ctx) return { ok: false, error: t("Only the owner can change the family PIN.", "المالك وحده يستطيع تغيير رمز العائلة.") };
  try {
    const pin = await rotateFamilyPin(ctx.userId);
    await writeAudit({
      actorId: ctx.userId,
      rowId: null,
      tableName: "family_settings",
      operation: "update",
      before: null,
      after: { event: "family_pin_changed" },
    });
    revalidatePath("/admin/members");
    return { ok: true, data: { pin } };
  } catch (e) {
    console.error("[family-pin] rotate failed:", e instanceof Error ? e.message : e);
    return { ok: false, error: t("Couldn't make a new family PIN. Please try again.", "تعذّر إنشاء رمز عائلة جديد. حاول مرة أخرى.") };
  }
}
