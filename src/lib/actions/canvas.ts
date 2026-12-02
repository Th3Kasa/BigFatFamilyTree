"use server";

import { revalidatePath } from "next/cache";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { memberDb } from "@/lib/db/member";
import { people, profiles } from "@/lib/db/schema";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_OFFSET = 100_000;

/**
 * Save a manual sideways nudge for a couple on the tree. The automatic
 * generation layout is the source of truth; this only stores the horizontal
 * offset from it (pos_x = offset, pos_y = null), so cards always stay in their
 * generation row. Only cards in the member's close family (enforced by RLS on people).
 */
export async function saveCardOffset(id: string, offset: number): Promise<{ success: boolean; error?: string }> {
  if (!UUID_RE.test(id) || !Number.isFinite(offset) || Math.abs(offset) > MAX_OFFSET) {
    return { success: false, error: "Invalid position." };
  }
  const db = await memberDb();
  const { data, error } = await db.run((tx) =>
    tx
      .update(people)
      .set({ pos_x: Math.round(offset), pos_y: null })
      .where(and(eq(people.id, id), isNull(people.deleted_at)))
      .returning({ id: people.id }),
  );
  if (error) return { success: false, error: error.message };
  // RLS silently filters rows a viewer may not change: treat "nothing updated" as a failure.
  if (!data || data.length === 0) return { success: false, error: "You can only move cards in your own close family." };
  revalidatePath("/");
  return { success: true };
}

/**
 * Save the birth order of a parent's children, oldest first. Writes
 * people.birth_order 1..n and clears manual nudges on those children and their
 * partners so the tree re-flows each branch into place (set_children_order).
 * Only within the member's close family (RLS on people, plus can_edit_person in the function).
 */
export async function saveChildrenOrder(parentId: string, childIds: string[]): Promise<{ success: boolean; error?: string }> {
  if (
    !UUID_RE.test(parentId) ||
    !Array.isArray(childIds) ||
    childIds.length === 0 ||
    childIds.length > 1000 ||
    !childIds.every((id) => typeof id === "string" && UUID_RE.test(id)) ||
    new Set(childIds).size !== childIds.length
  ) {
    return { success: false, error: "Invalid order." };
  }
  const db = await memberDb();
  // The list goes as ONE array parameter (sql.param), in order: the function numbers it 1..n.
  const { error } = await db.run((tx) =>
    tx.execute(sql`select public.set_children_order(${parentId}::uuid, ${sql.param(childIds)}::uuid[])`),
  );
  if (error) {
    // 42883 (undefined_function) is what PostgREST reported as PGRST202: the
    // birth-order migration isn't in this database yet.
    const message =
      error.code === "42501"
        ? "You can only change the order in your own close family."
        : error.code === "42883"
          ? "Birth order isn't switched on yet. Please try again later."
          : "Couldn't save the order.";
    return { success: false, error: message };
  }
  revalidatePath("/");
  revalidatePath("/person/[id]", "page");
  return { success: true };
}

/**
 * "Tidy up": clear every manual nudge (and any position saved by the old
 * layout) so the whole tree returns to the automatic generation layout.
 * Admins only, because it resets positions others may have set.
 */
export async function autoLayoutAll(): Promise<{ success: boolean; error?: string }> {
  const db = await memberDb();
  const userId = db.userId;
  if (!userId) return { success: false, error: "Please sign in first." };
  const { data: profile } = await db.run((tx) =>
    tx.select({ role: profiles.role }).from(profiles).where(eq(profiles.id, userId)).limit(1),
  );
  if (profile?.[0]?.role !== "admin") {
    return { success: false, error: "Only admins can tidy up the whole tree." };
  }

  const { error } = await db.run((tx) =>
    tx
      .update(people)
      .set({ pos_x: null, pos_y: null })
      .where(or(isNotNull(people.pos_x), isNotNull(people.pos_y))),
  );
  if (error) return { success: false, error: error.message };

  revalidatePath("/");
  return { success: true };
}
