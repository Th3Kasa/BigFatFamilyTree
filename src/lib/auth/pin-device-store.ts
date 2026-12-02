import "server-only";
import { cookies, headers } from "next/headers";
import { and, eq, inArray } from "drizzle-orm";
import { withService } from "@/lib/db/service";
import { pinDevices, profiles } from "@/lib/db/schema";
import { writeAudit } from "@/lib/members/account-admin";
import {
  clearedDeviceCookieOptions,
  DEVICE_COOKIE,
  deviceCookieOptions,
  deviceStatus,
  generateDeviceToken,
  hashDeviceToken,
  idsToEvict,
  isPlausibleToken,
  isUsablePinProfile,
  userAgentHint,
  type DeviceRow,
} from "@/lib/auth/pin-device";

// "Remember this device": the I/O half. app_service only; pin_devices has no
// client policies (migration 27). Nothing here logs or audits a token, and the
// cookie never carries a name, birthday or profile id.

export type RememberedDevice = {
  deviceId: string;
  profileId: string;
  nameKey: string;
  dateOfBirth: string | null;
  firstName: string;
  /** Initials for the avatar, e.g. "AM". The last name itself is not exposed. */
  initials: string;
};

export type DeviceLookup =
  | { state: "none" }
  /** A cookie is present but matches nothing usable: the caller should clear it. */
  | { state: "stale" }
  | { state: "ok"; device: RememberedDevice };

async function currentToken(): Promise<string | null> {
  const token = (await cookies()).get(DEVICE_COOKIE)?.value;
  return isPlausibleToken(token) ? token : null;
}

export async function clearDeviceCookie(): Promise<void> {
  (await cookies()).set(DEVICE_COOKIE, "", clearedDeviceCookieOptions());
}

async function setDeviceCookie(token: string): Promise<void> {
  (await cookies()).set(DEVICE_COOKIE, token, deviceCookieOptions());
}

/** last_used_at as the ISO string the pure rules in pin-device.ts expect. */
function toDeviceRow(row: { id: string; profile_id: string; last_used_at: Date | string }): DeviceRow {
  const t = row.last_used_at;
  return { id: row.id, profile_id: row.profile_id, last_used_at: t instanceof Date ? t.toISOString() : String(t) };
}

const firstLetter = (s: string | null | undefined) => Array.from((s ?? "").trim())[0]?.toUpperCase() ?? "";

/**
 * Resolve the cookie to a profile (read-only, so it is safe in a Server
 * Component). Unknown, expired and non-PIN profiles all come back as "stale".
 */
export async function lookupRememberedDevice(): Promise<DeviceLookup> {
  const raw = (await cookies()).get(DEVICE_COOKIE)?.value;
  if (raw === undefined) return { state: "none" };
  if (!isPlausibleToken(raw)) return { state: "stale" };

  const found = await withService(null, async (tx) => {
    const [row] = await tx
      .select({ id: pinDevices.id, profile_id: pinDevices.profile_id, last_used_at: pinDevices.last_used_at })
      .from(pinDevices)
      .where(eq(pinDevices.token_hash, hashDeviceToken(raw)))
      .limit(1);
    if (!row) return null;
    const [profile] = await tx
      .select({
        login_method: profiles.login_method,
        name_key: profiles.name_key,
        date_of_birth: profiles.date_of_birth,
        first_name: profiles.first_name,
        last_name: profiles.last_name,
      })
      .from(profiles)
      .where(eq(profiles.id, row.profile_id))
      .limit(1);
    return { row: toDeviceRow(row), profile: profile ?? null };
  });
  const row = found?.row ?? null;
  if (deviceStatus(row, Date.now()) !== "valid" || !row) return { state: "stale" };
  const profile = found?.profile ?? null;
  if (!isUsablePinProfile(profile) || !profile.first_name) return { state: "stale" };

  return {
    state: "ok",
    device: {
      deviceId: row.id,
      profileId: row.profile_id,
      nameKey: profile.name_key,
      dateOfBirth: profile.date_of_birth,
      firstName: profile.first_name,
      initials: firstLetter(profile.first_name) + firstLetter(profile.last_name),
    },
  };
}

/** Delete the row for the token in this request's cookie, if any. Returns whether a row went. */
async function deleteCurrentRow(profileId?: string): Promise<boolean> {
  const token = await currentToken();
  if (!token) return false;
  const byToken = eq(pinDevices.token_hash, hashDeviceToken(token));
  const deleted = await withService(profileId ?? null, (tx) =>
    tx
      .delete(pinDevices)
      .where(profileId ? and(byToken, eq(pinDevices.profile_id, profileId)) : byToken)
      .returning({ id: pinDevices.id }),
  );
  return deleted.length > 0;
}

/** "Not you?" and sign-out: forget THIS device only (row + cookie). Never throws. */
export async function forgetCurrentDevice(): Promise<void> {
  try {
    await deleteCurrentRow();
  } catch (e) {
    console.error("[pin-device] could not delete the device row:", e instanceof Error ? e.message : e);
  }
  try {
    await clearDeviceCookie();
  } catch {
    /* cookies can't be set from here (render context); the next action clears it */
  }
}

/**
 * Remember this device after a successful PIN sign-in/join. Best effort: a
 * failure here must never fail the sign-in itself.
 *  * the cookie already belongs to this member: just extend it;
 *  * otherwise issue a fresh token, drop whatever row the old cookie pointed at,
 *    and keep at most MAX_DEVICES_PER_PROFILE rows (oldest evicted).
 */
export async function rememberDevice(profileId: string): Promise<void> {
  try {
    const existing = await currentToken();
    if (existing) {
      const extended = await withService(profileId, async (tx) => {
        const [found] = await tx
          .select({ id: pinDevices.id, profile_id: pinDevices.profile_id, last_used_at: pinDevices.last_used_at })
          .from(pinDevices)
          .where(eq(pinDevices.token_hash, hashDeviceToken(existing)))
          .limit(1);
        if (!found) return false;
        const row = toDeviceRow(found);
        if (row.profile_id === profileId && deviceStatus(row, Date.now()) === "valid") {
          await tx.update(pinDevices).set({ last_used_at: new Date().toISOString() }).where(eq(pinDevices.id, row.id));
          return true;
        }
        await tx.delete(pinDevices).where(eq(pinDevices.id, row.id));
        return false;
      });
      if (extended) {
        await setDeviceCookie(existing);
        return;
      }
    }

    const token = generateDeviceToken();
    const hint = userAgentHint((await headers()).get("user-agent"));
    await withService(profileId, async (tx) => {
      const [inserted] = await tx
        .insert(pinDevices)
        .values({ profile_id: profileId, token_hash: hashDeviceToken(token), user_agent_hint: hint })
        .returning({ id: pinDevices.id });
      if (!inserted) throw new Error("no row stored");
      const rows = await tx
        .select({ id: pinDevices.id, profile_id: pinDevices.profile_id, last_used_at: pinDevices.last_used_at })
        .from(pinDevices)
        .where(eq(pinDevices.profile_id, profileId));
      const evict = idsToEvict(rows.map(toDeviceRow), inserted.id);
      if (evict.length > 0) await tx.delete(pinDevices).where(inArray(pinDevices.id, evict));
    });

    await setDeviceCookie(token);
    await writeAudit({
      actorId: profileId,
      rowId: profileId,
      operation: "update",
      before: null,
      after: { event: "pin_device_remembered", device: hint },
    });
  } catch (e) {
    console.error("[pin-device] remember failed:", e instanceof Error ? e.message : e);
  }
}

/** A successful PIN-only sign-in: extend the row and the cookie. Best effort. */
export async function touchDevice(deviceId: string): Promise<void> {
  try {
    const token = await currentToken();
    await withService(null, (tx) => tx.update(pinDevices).set({ last_used_at: new Date().toISOString() }).where(eq(pinDevices.id, deviceId)));
    if (token) await setDeviceCookie(token);
  } catch (e) {
    console.error("[pin-device] touch failed:", e instanceof Error ? e.message : e);
  }
}

/**
 * Delete every remembered device of a member (admin PIN reset, PIN change,
 * PIN set-up from email). Audits `pin_devices_revoked` with a count and the
 * reason, only when something was actually revoked. Returns how many.
 */
export async function revokeDevices(actorId: string, profileId: string, reason: string): Promise<number> {
  try {
    const deleted = await withService(actorId, (tx) =>
      tx.delete(pinDevices).where(eq(pinDevices.profile_id, profileId)).returning({ id: pinDevices.id }),
    );
    const count = deleted.length;
    if (count > 0) {
      await writeAudit({
        actorId,
        rowId: profileId,
        operation: "update",
        before: null,
        after: { event: "pin_devices_revoked", count, reason },
      });
    }
    return count;
  } catch (e) {
    console.error("[pin-device] revoke failed:", e instanceof Error ? e.message : e);
    return 0;
  }
}
