"use server";

import { revalidatePath } from "next/cache";
import { normalizePhotoValue } from "@/lib/storage/photo-path";
import { redirect } from "next/navigation";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { memberDb, type MemberDb } from "@/lib/db/member";
import { people, relationships } from "@/lib/db/schema";
import { personSchema } from "@/lib/validation/people";
import { generateSlug } from "@/lib/utils/slug";
import { OUT_OF_SCOPE, writeErrorMessage } from "@/lib/people/write-errors";

// Every statement runs as the signed-in member (memberDb: RLS and the scope
// guards apply exactly as with their Supabase session), each in its own
// transaction like each PostgREST request was, so a later failure never undoes
// an earlier write the messages below already report on.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PersonUpdate = Partial<typeof people.$inferInsert>;
type ParentSlot = "father_id" | "mother_id";

/** `{ father_id: id }` or `{ mother_id: id }`. */
const parentLink = (field: ParentSlot, id: string | null): PersonUpdate =>
  field === "father_id" ? { father_id: id } : { mother_id: id };

/** `.maybeSingle()` as PostgREST answered it: the row when exactly one matched, otherwise null. */
const onlyRow = <T>(rows: T[] | null): T | null => (rows && rows.length === 1 ? rows[0] : null);

/** One person's parent links and slug (null when not visible to the member, or on an error). */
async function readParents(db: MemberDb, id: string) {
  const { data } = await db.run((tx) =>
    tx
      .select({ father_id: people.father_id, mother_id: people.mother_id, slug: people.slug })
      .from(people)
      .where(eq(people.id, id))
      .limit(1),
  );
  return data?.[0] ?? null;
}

/** A person's gender (null when not visible to the member, or on an error). */
async function readGender(db: MemberDb, id: string) {
  const { data } = await db.run((tx) => tx.select({ gender: people.gender }).from(people).where(eq(people.id, id)).limit(1));
  return data?.[0] ?? null;
}

/** A person's slug row (null when not visible to the member, or on an error). */
async function readSlug(db: MemberDb, id: string) {
  const { data } = await db.run((tx) => tx.select({ slug: people.slug }).from(people).where(eq(people.id, id)).limit(1));
  return data?.[0] ?? null;
}

/** Set one parent slot on a living (not deleted) person; returns the ids RLS let through. */
function setParent(db: MemberDb, childId: string, field: ParentSlot, parentId: string) {
  return db.run((tx) =>
    tx
      .update(people)
      .set(parentLink(field, parentId))
      .where(and(eq(people.id, childId), isNull(people.deleted_at)))
      .returning({ id: people.id }),
  );
}

export type ActionState = {
  success: boolean;
  error?: string;
  fieldErrors?: Record<string, string>;
  personId?: string;
} | null;

function parseFormData(formData: FormData): Record<string, string | null> {
  return Object.fromEntries(
    [...formData.entries()].map(([k, v]) => [
      k,
      v instanceof File ? null : v === "" ? null : v,
    ]),
  );
}

async function uniqueSlug(
  db: MemberDb,
  base: string,
  excludeId?: string,
): Promise<string> {
  const safeBase = base || Math.random().toString(36).slice(2, 10);
  let candidate = safeBase;
  let n = 2;
  while (n < 200) {
    const slug = candidate;
    // people.slug is unique (people_slug_key), so at most one row matches.
    const { data } = await db.run((tx) =>
      tx
        .select({ id: people.id })
        .from(people)
        .where(excludeId ? and(eq(people.slug, slug), ne(people.id, excludeId)) : eq(people.slug, slug))
        .limit(1),
    );
    if (!data?.[0]) return candidate;
    candidate = `${safeBase}-${n++}`;
  }
  return Math.random().toString(36).slice(2, 10);
}

// ── createPerson ──────────────────────────────────────────────────────────────
export async function createPerson(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const raw = parseFormData(formData);
  const parsed = personSchema.safeParse({
    ...raw,
    is_placeholder: raw.is_placeholder === "true",
    gender: raw.gender ?? "unknown",
  });

  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0]?.toString() ?? "_";
      fieldErrors[key] = issue.message;
    }
    return { success: false, fieldErrors };
  }

  const db = await memberDb();
  const baseSlug = generateSlug(parsed.data.given_en, parsed.data.family_name_en, parsed.data.given_ar);
  const slug = await uniqueSlug(db, baseSlug);

  const { data: inserted, error } = await db.run((tx) =>
    tx.insert(people).values({ ...parsed.data, slug }).returning({ id: people.id, slug: people.slug }),
  );

  if (error) return { success: false, error: writeErrorMessage(error) };
  const data = inserted[0];

  const spouseId = raw.spouse_id;
  if (spouseId && UUID_RE.test(spouseId)) {
    const { error: relErr } = await db.run((tx) =>
      tx.insert(relationships).values({
        person_a_id: data.id,
        person_b_id: spouseId,
        type: "spouse",
        status: "current",
      }),
    );
    // Person is already committed; if link fails, redirect anyway — user can re-link from the family panel.
    if (relErr) {
      revalidatePath("/");
      redirect(`/person/${data.slug ?? data.id}`);
    }
  }

  revalidatePath("/");
  redirect(`/person/${data.slug ?? data.id}`);
}

// ── updatePerson ──────────────────────────────────────────────────────────────
export async function updatePerson(
  id: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const raw = parseFormData(formData);
  const parsed = personSchema.safeParse({
    ...raw,
    is_placeholder: raw.is_placeholder === "true",
    gender: raw.gender ?? "unknown",
  });

  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0]?.toString() ?? "_";
      fieldErrors[key] = issue.message;
    }
    return { success: false, fieldErrors };
  }

  const db = await memberDb();

  // Keep existing slug — don't regenerate on edit
  const existing = await readSlug(db, id);
  const existingSlug = existing?.slug ?? null;

  // Build update payload excluding undefined keys (so optional fields aren't nulled out)
  const raw2 = parseFormData(formData);
  const payload: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed.data)) {
    if (v === undefined) continue;
    // Only include nullable fields if user actually submitted them
    if (v === null && !(k in raw2)) continue;
    payload[k] = v;
  }

  const { data: updated, error } = await db.run((tx) =>
    tx
      .update(people)
      .set(payload as PersonUpdate)
      .where(and(eq(people.id, id), isNull(people.deleted_at)))
      .returning({ id: people.id }),
  );

  if (error) return { success: false, error: writeErrorMessage(error) };
  // RLS skips rows outside the editor's close family without an error.
  if (!updated || updated.length === 0) return { success: false, error: OUT_OF_SCOPE };

  revalidatePath("/");
  revalidatePath(`/person/${existingSlug ?? id}`);
  redirect(`/person/${existingSlug ?? id}`);
}

// ── createPersonQuick ─────────────────────────────────────────────────────────
// Like createPerson but no redirect — stays on canvas. Optionally wires
// spouse relationship or parent-child link based on hidden form fields.

export async function createPersonQuick(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const raw = parseFormData(formData);
  const parsed = personSchema.safeParse({
    ...raw,
    is_placeholder: raw.is_placeholder === "true",
    gender: raw.gender ?? "unknown",
  });

  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0]?.toString() ?? "_";
      fieldErrors[key] = issue.message;
    }
    return { success: false, fieldErrors };
  }

  const db = await memberDb();

  // Pre-flight: check child slot isn't already occupied before creating the person.
  const childId = raw.child_id;
  if (childId && UUID_RE.test(childId)) {
    const field = parsed.data.gender === "f" ? "mother_id" : "father_id";
    const existingChild = await readParents(db, childId);
    if (existingChild) {
      const occupiedId = existingChild[field];
      if (occupiedId) {
        const role = field === "father_id" ? "father" : "mother";
        return { success: false, error: `This person already has a ${role}. Unlink the existing one first.` };
      }
    }
  }

  const baseSlug = generateSlug(parsed.data.given_en, parsed.data.family_name_en, parsed.data.given_ar);
  const slug = await uniqueSlug(db, baseSlug);

  const { data, error } = await db.run((tx) =>
    tx.insert(people).values({ ...parsed.data, slug }).returning({ id: people.id }),
  );

  if (error) return { success: false, error: writeErrorMessage(error) };

  const newId = data[0].id;

  const spouseId = raw.spouse_id;
  if (spouseId && UUID_RE.test(spouseId)) {
    const { error: relErr } = await db.run((tx) =>
      tx.insert(relationships).values({
        person_a_id: newId,
        person_b_id: spouseId,
        type: "spouse",
        status: "current",
      }),
    );
    if (relErr) return { success: false, error: `Person added, but not linked as a partner: ${writeErrorMessage(relErr)}` };
  }

  if (childId && UUID_RE.test(childId)) {
    const field = parsed.data.gender === "f" ? "mother_id" : "father_id";
    const { data: linked, error: childErr } = await setParent(db, childId, field, newId);
    if (childErr) return { success: false, error: `Person added, but not linked as a parent: ${writeErrorMessage(childErr)}` };
    if (!linked || linked.length === 0) return { success: false, error: `Person added, but not linked as a parent: ${OUT_OF_SCOPE}` };
  }

  revalidatePath("/");
  if (spouseId && UUID_RE.test(spouseId)) revalidatePath(`/person/${spouseId}`);
  if (childId  && UUID_RE.test(childId))  revalidatePath(`/person/${childId}`);
  return { success: true, personId: newId };
}

// ── linkParentChild ────────────────────────────────────────────────────────────
// Links an existing person as a parent (the family panel's "Already in the tree").
export async function linkParentChild(parentId: string, childId: string): Promise<ActionState> {
  if (parentId === childId) return { success: false, error: "A person cannot be their own parent." };
  const db = await memberDb();

  const parent = await readGender(db, parentId);

  if (!parent) return { success: false, error: "Parent not found." };

  const field: ParentSlot = parent.gender === "f" ? "mother_id" : "father_id";

  // Guard: don't silently overwrite an existing parent link
  const ch = await readParents(db, childId);
  if (ch && ch[field] && ch[field] !== parentId) {
    const role = field === "father_id" ? "father" : "mother";
    return { success: false, error: `This person already has a ${role}. Unlink the existing one first.` };
  }

  const { data: linked, error } = await setParent(db, childId, field, parentId);

  if (error) return { success: false, error: writeErrorMessage(error) };
  if (!linked || linked.length === 0) return { success: false, error: OUT_OF_SCOPE };

  revalidatePath("/");
  revalidatePath(`/person/${childId}`);
  if (ch?.slug) revalidatePath(`/person/${ch.slug}`);
  return { success: true };
}

// ── updatePersonPhoto ─────────────────────────────────────────────────────────
// Lightweight photo-only update — bypasses the full personSchema so that
// inline avatar upload doesn't require all the other fields to be present.
export async function updatePersonPhoto(
  id: string,
  photoUrl: string | null,
): Promise<{ success: boolean; error?: string }> {
  // Store the bucket path (the bucket is private); a signed or public URL is reduced to it.
  const stored = photoUrl === null ? null : normalizePhotoValue(photoUrl);
  if (photoUrl !== null && stored === null) {
    return { success: false, error: "Invalid photo" };
  }

  const db = await memberDb();

  const existing = await readSlug(db, id);

  const { data: updated, error } = await db.run((tx) =>
    tx
      .update(people)
      .set({ photo_url: stored })
      .where(and(eq(people.id, id), isNull(people.deleted_at)))
      .returning({ id: people.id }),
  );

  if (error) return { success: false, error: writeErrorMessage(error) };
  if (!updated || updated.length === 0) return { success: false, error: OUT_OF_SCOPE };

  revalidatePath("/");
  const slug = existing?.slug;
  if (slug) revalidatePath(`/person/${slug}`);
  revalidatePath(`/person/${id}`);

  return { success: true };
}

// ── unlinkParent ──────────────────────────────────────────────────────────────
// Clears father_id or mother_id on the child (whichever currently points to parentId).
export async function unlinkParent(
  parentId: string,
  childId: string,
): Promise<{ success: boolean; error?: string }> {
  const db = await memberDb();

  const ch = await readParents(db, childId);

  if (!ch) return { success: false, error: "Child not found." };

  const field: ParentSlot | null =
    ch.father_id === parentId
      ? "father_id"
      : ch.mother_id === parentId
        ? "mother_id"
        : null;

  if (!field) return { success: false, error: "Parent link not found." };

  const { data: unlinked, error } = await db.run((tx) =>
    tx.update(people).set(parentLink(field, null)).where(eq(people.id, childId)).returning({ id: people.id }),
  );

  if (error) return { success: false, error: writeErrorMessage(error) };
  if (!unlinked || unlinked.length === 0) return { success: false, error: OUT_OF_SCOPE };

  revalidatePath("/");
  if (ch.slug) revalidatePath(`/person/${ch.slug}`);
  revalidatePath(`/person/${childId}`);
  return { success: true };
}

// ── linkSpouse ────────────────────────────────────────────────────────────────
// Creates a spouse relationship between two existing people. Idempotent.
// If a row already exists, updates its status when the caller's status differs.
export async function linkSpouse(
  personAId: string,
  personBId: string,
  status: "current" | "divorced" | "widowed" = "current",
): Promise<{ success: boolean; error?: string; relationshipId?: string }> {
  if (personAId === personBId) {
    return { success: false, error: "Cannot marry a person to themselves." };
  }

  const db = await memberDb();

  // Either direction. Like PostgREST's maybeSingle(), two matching rows count as none.
  const { data: existingRows } = await db.run((tx) =>
    tx
      .select({ id: relationships.id, status: relationships.status })
      .from(relationships)
      .where(
        and(
          eq(relationships.type, "spouse"),
          or(
            and(eq(relationships.person_a_id, personAId), eq(relationships.person_b_id, personBId)),
            and(eq(relationships.person_a_id, personBId), eq(relationships.person_b_id, personAId)),
          ),
        ),
      )
      .limit(2),
  );
  const existing = onlyRow(existingRows);

  if (existing) {
    const cur = existing;
    if (cur.status !== status) {
      const { data: changed, error: upErr } = await db.run((tx) =>
        tx.update(relationships).set({ status }).where(eq(relationships.id, cur.id)).returning({ id: relationships.id }),
      );
      if (upErr) return { success: false, error: writeErrorMessage(upErr) };
      if (!changed || changed.length === 0) return { success: false, error: OUT_OF_SCOPE };
    }
    revalidatePath("/");
    revalidatePath(`/person/${personAId}`);
    revalidatePath(`/person/${personBId}`);
    return { success: true, relationshipId: cur.id };
  }

  const { data, error } = await db.run((tx) =>
    tx
      .insert(relationships)
      .values({
        person_a_id: personAId,
        person_b_id: personBId,
        type: "spouse",
        status,
      })
      .returning({ id: relationships.id }),
  );

  if (error) return { success: false, error: writeErrorMessage(error) };

  revalidatePath("/");
  revalidatePath(`/person/${personAId}`);
  revalidatePath(`/person/${personBId}`);
  return { success: true, relationshipId: data[0].id };
}

// ── linkChild ─────────────────────────────────────────────────────────────────
// Sets parentId as the father_id or mother_id of childId: the slot the caller
// names explicitly (when the parents' genders don't decide it), otherwise by the
// parent's gender. Fills an empty slot only. Idempotent.
export async function linkChild(
  parentId: string,
  childId: string,
  slot?: "father_id" | "mother_id",
): Promise<{ success: boolean; error?: string }> {
  if (parentId === childId) {
    return { success: false, error: "Cannot link a person to themselves." };
  }
  if (slot !== undefined && slot !== "father_id" && slot !== "mother_id") {
    return { success: false, error: "Invalid parent slot." };
  }

  const db = await memberDb();
  const parent = await readGender(db, parentId);
  if (!parent) return { success: false, error: "Parent not found." };

  const field: ParentSlot = slot ?? (parent.gender === "f" ? "mother_id" : "father_id");

  const ch = await readParents(db, childId);
  if (ch && ch[field] && ch[field] !== parentId) {
    const role = field === "father_id" ? "father" : "mother";
    return { success: false, error: `This child already has a ${role}. Unlink the existing one first.` };
  }

  const { data: linked, error } = await setParent(db, childId, field, parentId);

  if (error) return { success: false, error: writeErrorMessage(error) };
  if (!linked || linked.length === 0) return { success: false, error: OUT_OF_SCOPE };

  revalidatePath("/");
  revalidatePath(`/person/${childId}`);
  if (ch?.slug) revalidatePath(`/person/${ch.slug}`);
  return { success: true };
}

// ── addSibling ────────────────────────────────────────────────────────────────
// Marks two people as siblings. Siblings are implicit through a shared parent,
// so this action either reuses an existing common parent or creates a
// placeholder parent and assigns both children.
//
// Resolution order (first match wins):
//   1. Already siblings → no-op, success
//   2. personA has a father/mother → copy that FK to personB
//   3. personB has a father/mother → copy that FK to personA
//   4. Neither has a parent → create an "Unknown parent" placeholder and
//      assign both as father_id (gender unknown, so the father slot keeps
//      mother_id free for a real mother). "Fill in their details" on that
//      card turns it into a real person later.
export async function addSibling(
  personAId: string,
  personBId: string,
): Promise<{ success: boolean; error?: string; placeholderId?: string }> {
  if (personAId === personBId) {
    return { success: false, error: "Cannot link a person to themselves." };
  }

  const db = await memberDb();

  const { data: rows } = await db.run((tx) =>
    tx
      .select({ id: people.id, father_id: people.father_id, mother_id: people.mother_id, slug: people.slug })
      .from(people)
      .where(inArray(people.id, [personAId, personBId])),
  );

  const records = rows ?? [];
  const a = records.find((r) => r.id === personAId);
  const b = records.find((r) => r.id === personBId);
  if (!a || !b) return { success: false, error: "Person not found." };

  const shareFather =
    a.father_id && b.father_id && a.father_id === b.father_id;
  const shareMother =
    a.mother_id && b.mother_id && a.mother_id === b.mother_id;
  if (shareFather || shareMother) {
    return { success: true };
  }

  // Refuse if both already have different parents — merging them is destructive.
  if (a.father_id && b.father_id && a.father_id !== b.father_id) {
    return { success: false, error: "These two people have different fathers — unlink one first." };
  }
  if (a.mother_id && b.mother_id && a.mother_id !== b.mother_id) {
    return { success: false, error: "These two people have different mothers — unlink one first." };
  }

  // Case 2: a has a parent → copy to b
  if (a.father_id && !b.father_id) {
    const value = a.father_id;
    const { data: linked, error } = await db.run((tx) =>
      tx.update(people).set({ father_id: value }).where(eq(people.id, personBId)).returning({ id: people.id }),
    );
    if (error) return { success: false, error: writeErrorMessage(error) };
    if (!linked || linked.length === 0) return { success: false, error: OUT_OF_SCOPE };
  } else if (a.mother_id && !b.mother_id) {
    const value = a.mother_id;
    const { data: linked, error } = await db.run((tx) =>
      tx.update(people).set({ mother_id: value }).where(eq(people.id, personBId)).returning({ id: people.id }),
    );
    if (error) return { success: false, error: writeErrorMessage(error) };
    if (!linked || linked.length === 0) return { success: false, error: OUT_OF_SCOPE };
  } else if (b.father_id && !a.father_id) {
    const value = b.father_id;
    const { data: linked, error } = await db.run((tx) =>
      tx.update(people).set({ father_id: value }).where(eq(people.id, personAId)).returning({ id: people.id }),
    );
    if (error) return { success: false, error: writeErrorMessage(error) };
    if (!linked || linked.length === 0) return { success: false, error: OUT_OF_SCOPE };
  } else if (b.mother_id && !a.mother_id) {
    const value = b.mother_id;
    const { data: linked, error } = await db.run((tx) =>
      tx.update(people).set({ mother_id: value }).where(eq(people.id, personAId)).returning({ id: people.id }),
    );
    if (error) return { success: false, error: writeErrorMessage(error) };
    if (!linked || linked.length === 0) return { success: false, error: OUT_OF_SCOPE };
  } else {
    // Neither has a parent: link both through an "Unknown parent" card.
    const slug = await uniqueSlug(db, "unknown-parent");
    const { data: createdRows, error: insErr } = await db.run((tx) =>
      tx.insert(people).values({ is_placeholder: true, gender: "unknown", slug }).returning({ id: people.id }),
    );
    const created = createdRows?.[0];
    if (insErr || !created) return { success: false, error: insErr ? writeErrorMessage(insErr) : "Couldn't add the unknown parent." };
    const { data: linked, error } = await db.run((tx) =>
      tx
        .update(people)
        .set({ father_id: created.id })
        .where(and(inArray(people.id, [personAId, personBId]), isNull(people.deleted_at)))
        .returning({ id: people.id }),
    );
    if (error || !linked || linked.length < 2) {
      // Undo: the placeholder was added by this member, so they may remove it again.
      // Best effort, as before: a failed undo step is not reported.
      if (linked && linked.length > 0) {
        const linkedIds = linked.map((r) => r.id);
        await db.run((tx) =>
          tx
            .update(people)
            .set({ father_id: null })
            .where(and(inArray(people.id, linkedIds), eq(people.father_id, created.id))),
        );
      }
      await db.run((tx) => tx.update(people).set({ deleted_at: new Date().toISOString() }).where(eq(people.id, created.id)));
      return { success: false, error: error ? writeErrorMessage(error) : OUT_OF_SCOPE };
    }
    revalidateSiblings(a, b);
    return { success: true, placeholderId: created.id };
  }

  revalidateSiblings(a, b);
  return { success: true };
}

function revalidateSiblings(a: { id: string; slug: string | null }, b: { id: string; slug: string | null }) {
  revalidatePath("/");
  for (const p of [a, b]) {
    revalidatePath(`/person/${p.id}`);
    if (p.slug) revalidatePath(`/person/${p.slug}`);
  }
}

// ── deletePerson (soft delete — redirects, for full-page flows) ──────────────
// public.delete_person checks permission first (admins: anyone; editors: an
// unclaimed person they added), then clears the parent links pointing at the
// person and soft-deletes them in one transaction.
async function softDeletePerson(id: string): Promise<{ success: boolean; error?: string }> {
  const db = await memberDb();
  const { error } = await db.run((tx) => tx.execute(sql`select public.delete_person(${id}::uuid)`));
  if (error) return { success: false, error: writeErrorMessage(error) };
  return { success: true };
}

export async function deletePerson(id: string) {
  const result = await softDeletePerson(id);
  if (!result.success) return result;
  revalidatePath("/");
  redirect("/");
}

// ── deletePersonCanvas (soft delete — no redirect, for in-canvas use) ────────
export async function deletePersonCanvas(id: string): Promise<{ success: boolean; error?: string }> {
  const result = await softDeletePerson(id);
  if (!result.success) return result;
  revalidatePath("/");
  return { success: true };
}
