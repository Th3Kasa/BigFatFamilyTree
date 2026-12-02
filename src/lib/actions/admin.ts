"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { memberDb } from "@/lib/db/member";
import { profiles } from "@/lib/db/schema";
import { roleUpdateSchema } from "@/lib/validation/admin";
import { canBecomeAdmin, NEEDS_EMAIL_FOR_ADMIN } from "@/lib/members/account-admin";

export type AdminActionState = {
  success: boolean;
  error?: string;
} | null;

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

  // Every statement runs as the signed-in admin (RLS and the role guards apply).
  const db = await memberDb();
  const userId = db.userId;
  if (!userId) redirect("/login");

  const { data: caller } = await db.run((tx) =>
    tx.select({ role: profiles.role }).from(profiles).where(eq(profiles.id, userId)).limit(1),
  );

  if (caller?.[0]?.role !== "admin") {
    return { success: false, error: "Forbidden." };
  }

  // Admins sign in by email, so an account with only a PIN can't become one.
  if (parsed.data.role === "admin" && !(await canBecomeAdmin(parsed.data.userId))) {
    return { success: false, error: NEEDS_EMAIL_FOR_ADMIN.en };
  }

  const { error } = await db.run((tx) =>
    tx.update(profiles).set({ role: parsed.data.role }).where(eq(profiles.id, parsed.data.userId)),
  );

  if (error) return { success: false, error: error.message };

  revalidatePath("/admin");
  return { success: true };
}
