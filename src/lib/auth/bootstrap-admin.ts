import "server-only";
import { count, eq, sql } from "drizzle-orm";
import { withService, type Tx } from "@/lib/db/service";
import { profiles } from "@/lib/db/schema";
import { errorMessage } from "@/lib/db/errors";

// BOOTSTRAP_ADMIN_CREDENTIALS exists to create the FIRST admin of a fresh
// install. Once any admin exists it does nothing: it never re-promotes anyone
// on a later sign-in and never resets a password.

/** The one message every bootstrap failure shows, so nothing about the allowlist or accounts leaks. */
export const BOOTSTRAP_FAILED = "Sign-in failed";

/** How many admins exist; null if that could not be read (treated as "not zero", so nothing is promoted). */
export async function countAdmins(tx?: Tx): Promise<number | null> {
  const run = async (t: Tx) => {
    const [row] = await t.select({ n: count() }).from(profiles).where(eq(profiles.role, "admin"));
    return Number(row?.n ?? 0);
  };
  try {
    return tx ? await run(tx) : await withService(null, run);
  } catch (e) {
    console.error("[bootstrap] could not count admins:", errorMessage(e));
    return null;
  }
}

/**
 * Make this user the first admin, but only while there are zero admins.
 * Serialised with a transaction-scoped advisory lock, so two first sign-ins at
 * the same moment cannot both win. Returns true if it promoted.
 */
export async function promoteIfNoAdmins(userId: string): Promise<boolean> {
  try {
    return await withService(userId, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('bfft:bootstrap-admin'))`);
      if ((await countAdmins(tx)) !== 0) return false;
      const promoted = await tx
        .update(profiles)
        .set({ role: "admin", approved_at: new Date().toISOString() })
        .where(eq(profiles.id, userId))
        .returning({ id: profiles.id });
      return promoted.length === 1;
    });
  } catch (e) {
    console.error("[bootstrap] promotion failed:", errorMessage(e));
    return false;
  }
}
