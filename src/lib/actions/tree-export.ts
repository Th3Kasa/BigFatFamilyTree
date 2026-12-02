"use server";

import { and, asc, eq, isNull } from "drizzle-orm";
import { getSessionUser } from "@/lib/auth/session";
import { withUser } from "@/lib/db/client";
import { errorMessage } from "@/lib/db/errors";
import { people, profiles, relationships } from "@/lib/db/schema";
import { relationshipColumns, treeColumns } from "@/lib/data/people";
import { fetchBirthOrders, withBirthOrder } from "@/lib/people/birth-order";
import { withSignedPhotos } from "@/lib/storage/photos";
import type { PersonInput, RelationshipInput } from "@/lib/graph/transform";

export type TreeExportData =
  | { ok: true; people: PersonInput[]; relationships: RelationshipInput[] }
  | { ok: false; reason: "not-linked" | "failed" };

const NOT_LINKED: TreeExportData = { ok: false, reason: "not-linked" };

/**
 * Everyone on the tree, for the printable PDF. Only for accounts linked to a
 * person on the tree (an unapproved account can't read its linked person, so it
 * lands here too); RLS (withUser, as the member) still decides which rows come
 * back. The button that calls this hides itself for other accounts, but this
 * check is the one that counts.
 *
 * "failed" means try again (a lost session or a database hiccup); "not-linked"
 * means ask an admin, so it is only ever said when the lookups actually worked.
 */
export async function loadTreeForExport(): Promise<TreeExportData> {
  const user = await getSessionUser();
  if (!user) return { ok: false, reason: "failed" };

  let loaded: { rows: PersonInput[]; rels: RelationshipInput[]; birthOrders: Map<string, number> } | null;
  try {
    // Every error below means "failed", so one transaction is enough; the
    // birth-order read keeps its own fallback in a savepoint.
    loaded = await withUser(user.id, async (tx) => {
      const [profile] = await tx.select({ person_id: profiles.person_id }).from(profiles).where(eq(profiles.id, user.id)).limit(1);
      if (!profile?.person_id) return null;

      const [me] = await tx
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.id, profile.person_id), isNull(people.deleted_at)))
        .limit(1);
      if (!me) return null;

      const rows = await tx.select(treeColumns).from(people).where(isNull(people.deleted_at)).orderBy(asc(people.given_en));
      const rels = await tx.select(relationshipColumns).from(relationships);
      const birthOrders = await fetchBirthOrders(tx);
      return { rows: rows as PersonInput[], rels: rels as RelationshipInput[], birthOrders };
    });
  } catch (e) {
    return failed(errorMessage(e));
  }
  if (!loaded) return NOT_LINKED;
  return {
    ok: true,
    people: withBirthOrder(await withSignedPhotos(null, loaded.rows), loaded.birthOrders),
    relationships: loaded.rels,
  };
}

function failed(message: string | undefined): TreeExportData {
  console.error("[tree-export] load failed:", message);
  return { ok: false, reason: "failed" };
}
