"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { memberDb } from "@/lib/db/member";
import { profiles } from "@/lib/db/schema";
import { roleUpdateSchema } from "@/lib/validation/admin";
import { canBecomeAdmin, NEEDS_EMAIL_FOR_ADMIN } from "@/lib/members/account-admin";
import { callerOf, canActOn, isSuperAdminGuardError } from "@/lib/members/permissions";
import { isLastAdminError } from "@/lib/members/rules";

export type AdminActionState = {
  success: boolean;
  error?: string;
} | null;

const OWNER_ONLY = "Only the owner can make or remove admins.";
const FAILED = "Couldn't change the role. Please try again.";

export async function updateUserRole(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const parsed = roleUpdateSchema.safeParse({
    userId: formData.get("userId")?.toString(),
    role: formData.get("role")?.toString(),
  });

  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const { userId: targetId, role: newRole } = parsed.data;

  // Every statement runs as the signed-in admin (RLS and the role guards apply).
  const db = await memberDb();
  const userId = db.userId;
  if (!userId) redirect("/login");

  const { data: callerRows } = await db.run((tx) =>
    tx
      .select({ role: profiles.role, is_super_admin: profiles.is_super_admin })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1),
  );
  const caller = callerRows?.[0];
  if (!caller || (caller.role !== "admin" && !caller.is_super_admin)) {
    return { success: false, error: "Forbidden." };
  }

  // The same owner / super-admin rule as changeMemberRole (src/lib/actions/members.ts):
  // normal admins switch Viewer / Editor; anything to or from Admin, and the
  // owner's own account, is the owner's call. The database guard repeats it.
  const { data: targetRows } = await db.run((tx) =>
    tx
      .select({ id: profiles.id, role: profiles.role, is_super_admin: profiles.is_super_admin })
      .from(profiles)
      .where(eq(profiles.id, targetId))
      .limit(1),
  );
  const target = targetRows?.[0];
  if (!target) return { success: false, error: "That member no longer exists." };
  const verdict = canActOn(
    callerOf({ role: "admin", is_super_admin: caller.is_super_admin }),
    userId,
    "change_role",
    { id: target.id, role: target.role, isSuperAdmin: !!target.is_super_admin },
    newRole,
  );
  if (!verdict.ok) {
    if (verdict.reason === "same_role") return { success: false, error: "That's already their role." };
    if (verdict.reason === "super_admin") return { success: false, error: "The owner's account can't be changed." };
    return { success: false, error: OWNER_ONLY };
  }

  // Admins sign in by email, so an account with only a PIN can't become one.
  if (newRole === "admin" && !(await canBecomeAdmin(targetId))) {
    return { success: false, error: NEEDS_EMAIL_FOR_ADMIN.en };
  }

  const { data, error } = await db.run((tx) =>
    tx.update(profiles).set({ role: newRole }).where(eq(profiles.id, targetId)).returning({ id: profiles.id }),
  );

  // Never the database's own text: a friendly message for the guards, else a generic one.
  if (isLastAdminError(error)) {
    return { success: false, error: "There must always be at least one admin. Make someone else an admin first." };
  }
  if (isSuperAdminGuardError(error)) return { success: false, error: OWNER_ONLY };
  if (error || !data || data.length === 0) return { success: false, error: FAILED };

  revalidatePath("/admin");
  return { success: true };
}
