"use server";

import { revalidatePath } from "next/cache";
import { and, eq, or } from "drizzle-orm";
import { memberDb, type MemberDb } from "@/lib/db/member";
import { relationships } from "@/lib/db/schema";
import type { ActionState } from "@/lib/actions/people";
import { OUT_OF_SCOPE, writeErrorMessage } from "@/lib/people/write-errors";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_TYPES = ["spouse", "adopted_by", "raised_by", "godparent"] as const;
const VALID_STATUSES = ["current", "divorced", "widowed"] as const;
type RelType = (typeof VALID_TYPES)[number];
type RelStatus = (typeof VALID_STATUSES)[number];

/** `.maybeSingle()` as PostgREST answered it: the row when exactly one matched, otherwise null. */
const onlyRow = <T>(rows: T[] | null): T | null => (rows && rows.length === 1 ? rows[0] : null);

/** A relationship of this type between the two people, stored in either direction. */
const between = (type: RelType, x: string, y: string) =>
  and(
    eq(relationships.type, type),
    or(
      and(eq(relationships.person_a_id, x), eq(relationships.person_b_id, y)),
      and(eq(relationships.person_a_id, y), eq(relationships.person_b_id, x)),
    ),
  );

/** Both parties of a relationship, read before it changes so both profiles are refreshed. */
async function parties(db: MemberDb, relationshipId: string) {
  const { data } = await db.run((tx) =>
    tx
      .select({ person_a_id: relationships.person_a_id, person_b_id: relationships.person_b_id })
      .from(relationships)
      .where(eq(relationships.id, relationshipId))
      .limit(1),
  );
  return data?.[0] ?? null;
}

export async function createRelationship(
  personId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState & { id?: string }> {
  const otherPersonId = formData.get("other_person_id")?.toString()?.trim();
  const type = formData.get("type")?.toString();
  const status = formData.get("status")?.toString();

  if (!otherPersonId || !type || !status) {
    return { success: false, error: "All fields are required." };
  }

  if (!UUID_RE.test(otherPersonId)) {
    return { success: false, error: "Invalid person ID." };
  }

  if (!VALID_TYPES.includes(type as RelType)) {
    return { success: false, error: "Invalid relationship type." };
  }
  if (!VALID_STATUSES.includes(status as RelStatus)) {
    return { success: false, error: "Invalid relationship status." };
  }

  const db = await memberDb();

  // Idempotency: return success if the relationship already exists (either direction).
  const { data: dupRows } = await db.run((tx) =>
    tx
      .select({ id: relationships.id })
      .from(relationships)
      .where(between(type as RelType, personId, otherPersonId))
      .limit(2),
  );
  const dup = onlyRow(dupRows);
  if (dup) {
    revalidatePath("/");
    revalidatePath(`/person/${personId}`);
    revalidatePath(`/person/${otherPersonId}`);
    return { success: true, id: dup.id };
  }

  const { data, error } = await db.run((tx) =>
    tx
      .insert(relationships)
      .values({
        person_a_id: personId,
        person_b_id: otherPersonId,
        type: type as RelType,
        status: status as RelStatus,
      })
      .returning({ id: relationships.id }),
  );

  if (error) return { success: false, error: writeErrorMessage(error) };

  revalidatePath("/");
  revalidatePath(`/person/${personId}`);
  revalidatePath(`/person/${otherPersonId}`);
  return { success: true, id: data[0].id };
}

export async function deleteRelationship(
  relationshipId: string,
  personId: string,
): Promise<ActionState> {
  const db = await memberDb();

  // Fetch both parties before deleting so we can revalidate both profiles.
  const rel = await parties(db, relationshipId);

  const { data: removed, error } = await db.run((tx) =>
    tx.delete(relationships).where(eq(relationships.id, relationshipId)).returning({ id: relationships.id }),
  );

  if (error) return { success: false, error: writeErrorMessage(error) };
  if (!removed || removed.length === 0) return { success: false, error: OUT_OF_SCOPE };

  revalidatePath("/");
  if (rel) {
    revalidatePath(`/person/${rel.person_a_id}`);
    revalidatePath(`/person/${rel.person_b_id}`);
  } else {
    revalidatePath(`/person/${personId}`);
  }
  return { success: true };
}

export async function updateRelationshipStatus(
  relationshipId: string,
  status: RelStatus,
): Promise<{ success: boolean; error?: string }> {
  if (!VALID_STATUSES.includes(status)) {
    return { success: false, error: "Invalid status." };
  }

  const db = await memberDb();

  const rel = await parties(db, relationshipId);

  const { data: changed, error } = await db.run((tx) =>
    tx.update(relationships).set({ status }).where(eq(relationships.id, relationshipId)).returning({ id: relationships.id }),
  );

  if (error) return { success: false, error: writeErrorMessage(error) };
  if (!changed || changed.length === 0) return { success: false, error: OUT_OF_SCOPE };

  revalidatePath("/");
  if (rel) {
    revalidatePath(`/person/${rel.person_a_id}`);
    revalidatePath(`/person/${rel.person_b_id}`);
  }
  return { success: true };
}
