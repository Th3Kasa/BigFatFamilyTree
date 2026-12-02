import "server-only";
import { eq } from "drizzle-orm";
import { withService } from "@/lib/db/service";
import { familySettings } from "@/lib/db/schema";
import { generateFamilyPin } from "@/lib/auth/pin-crypto";

// The family PIN: a 6-digit invite code the owner shares in the family group.
// It only proves "this person was told about the site"; new accounts still wait
// for an admin's approval. Stored in public.family_settings (admins can read it,
// only the super admin can change it); the server reads it as app_service.
// Callers must have verified the caller's role before calling the admin helpers.

const KEY = "family_pin";

/** Where the family PIN is kept. The default is the database; tests pass a fake. */
export type FamilyPinStore = {
  /** The stored value, or null when there is none. Throws when it can't be read. */
  read(): Promise<string | null>;
  /** Store `value` only if nothing is stored yet (two first reads agree on one winner). */
  insertIfAbsent(value: string): Promise<void>;
  /** Replace the stored value. */
  write(value: string, updatedBy: string): Promise<void>;
};

export function databaseFamilyPinStore(): FamilyPinStore {
  return {
    async read() {
      const [row] = await withService(null, (tx) =>
        tx.select({ value: familySettings.value }).from(familySettings).where(eq(familySettings.key, KEY)).limit(1),
      );
      return row?.value ?? null;
    },
    async insertIfAbsent(value) {
      await withService(null, (tx) =>
        tx.insert(familySettings).values({ key: KEY, value }).onConflictDoNothing({ target: familySettings.key }),
      );
    },
    async write(value, updatedBy) {
      const now = new Date().toISOString();
      await withService(updatedBy, (tx) =>
        tx
          .insert(familySettings)
          .values({ key: KEY, value, updated_at: now, updated_by: updatedBy })
          .onConflictDoUpdate({ target: familySettings.key, set: { value, updated_at: now, updated_by: updatedBy } }),
      );
    },
  };
}

async function read(store: FamilyPinStore): Promise<string | null> {
  let value: string | null;
  try {
    value = await store.read();
  } catch (e) {
    throw new Error(`family PIN read failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  return value && /^\d{6}$/.test(value) ? value : null;
}

/**
 * The current family PIN. On the very first read a random one is created
 * (insert-if-absent, so two simultaneous first reads agree on the winner).
 */
export async function getOrCreateFamilyPin(store: FamilyPinStore = databaseFamilyPinStore()): Promise<string> {
  const existing = await read(store);
  if (existing) return existing;
  await store.insertIfAbsent(generateFamilyPin());
  const created = await read(store);
  if (!created) throw new Error("family PIN could not be created");
  return created;
}

/** Replace the family PIN. Existing members are unaffected; only new joins need the new code. */
export async function rotateFamilyPin(updatedBy: string, store: FamilyPinStore = databaseFamilyPinStore()): Promise<string> {
  const previous = await read(store);
  let next = generateFamilyPin();
  while (next === previous) next = generateFamilyPin();
  try {
    await store.write(next, updatedBy);
  } catch (e) {
    throw new Error(`family PIN update failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  return next;
}
