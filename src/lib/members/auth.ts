import "server-only";
import { eq } from "drizzle-orm";
import { withUser } from "@/lib/db/client";
import { profiles } from "@/lib/db/schema";
import { errorMessage } from "@/lib/db/errors";
import { getSessionUser } from "@/lib/auth/session";

export type AdminContext = {
  userId: string;
  /** The owner account: may add/remove members and admins. */
  isSuperAdmin: boolean;
};

/**
 * Server-side admin gate for every admin action. RLS also protects the tables,
 * but we never rely on it alone: the caller's role is read from `profiles` on
 * every call. Returns null unless the caller is a signed-in admin (and on a
 * database error, as the old client's `data: null` did).
 */
export async function getAdminContext(): Promise<AdminContext | null> {
  const user = await getSessionUser();
  if (!user) return null;

  let profile: { role: string; is_super_admin: boolean } | undefined;
  try {
    [profile] = await withUser(user.id, (tx) =>
      tx
        .select({ role: profiles.role, is_super_admin: profiles.is_super_admin })
        .from(profiles)
        .where(eq(profiles.id, user.id))
        .limit(1),
    );
  } catch (e) {
    console.error("[admin] role lookup failed:", errorMessage(e));
    return null;
  }
  if (profile?.role !== "admin" && !profile?.is_super_admin) return null;

  return { userId: user.id, isSuperAdmin: !!profile?.is_super_admin };
}

/** Like getAdminContext(), but only for the super admin. Re-read from the database on every call. */
export async function getSuperAdminContext(): Promise<AdminContext | null> {
  const ctx = await getAdminContext();
  return ctx?.isSuperAdmin ? ctx : null;
}

/** The signed-in user's id (verified session), or null. */
export async function getSignedInUserId(): Promise<{ userId: string } | null> {
  const user = await getSessionUser();
  return user ? { userId: user.id } : null;
}
