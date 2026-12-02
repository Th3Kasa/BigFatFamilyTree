import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { inSavepoint } from "@/lib/db/result";
import type { EditableScope } from "@/components/providers/role-provider";

// Who the signed-in member may edit, from the database's own rule
// (public.my_editable_person_ids / can_edit_person, migration 31): admins
// everyone; editors their close family and people they added; viewers nobody.
// Used to decide which editing controls to show. RLS enforces the writes.
// `tx` must be the member's own transaction (withUser): both functions answer
// for auth.uid(). Each call runs in a savepoint so a failure leaves the
// caller's transaction usable.

export async function fetchEditableScope(tx: Tx, role: string | null | undefined): Promise<EditableScope> {
  if (role === "admin") return "all";
  if (role !== "editor") return [];
  const { data, error } = await inSavepoint(tx, (sp) =>
    sp.execute<{ ids: string[] | null }>(sql`select public.my_editable_person_ids() as ids`),
  );
  if (error) {
    // Before migration 31 the function does not exist: show nothing as editable
    // rather than everything (the database is the real gate either way).
    console.error("[edit-scope] my_editable_person_ids failed:", error.message);
    return [];
  }
  const ids = data.rows[0]?.ids ?? null;
  if (ids === null) return "all";
  return Array.isArray(ids) ? ids : [];
}

/** May the signed-in member edit this one person? */
export async function canEditPerson(tx: Tx, role: string | null | undefined, personId: string): Promise<boolean> {
  if (role === "admin") return true;
  if (role !== "editor") return false;
  const { data, error } = await inSavepoint(tx, (sp) =>
    sp.execute<{ ok: boolean | null }>(sql`select public.can_edit_person(${personId}::uuid) as ok`),
  );
  if (error) {
    console.error("[edit-scope] can_edit_person failed:", error.message);
    return false;
  }
  return data.rows[0]?.ok === true;
}
