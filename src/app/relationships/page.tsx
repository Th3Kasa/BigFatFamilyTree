import type { Metadata } from "next";
import { asc, isNull } from "drizzle-orm";
import { getSessionUser } from "@/lib/auth/session";
import { people, relationships } from "@/lib/db/schema";
import { memberRead } from "@/lib/data/read";
import { relationshipColumns } from "@/lib/data/people";
import { getLang } from "@/lib/lang/server";
import { buildGraphElements } from "@/lib/graph/transform";
import { RelationshipFinder } from "@/components/relationships/RelationshipFinder";
import { withSignedPhotos } from "@/lib/storage/photos";
import { fetchBirthOrders, withBirthOrder } from "@/lib/people/birth-order";
import type { PersonInput, RelationshipInput } from "@/lib/graph/transform";

const TREE_COLUMNS = {
  id: people.id,
  slug: people.slug,
  given_en: people.given_en,
  given_ar: people.given_ar,
  family_name_en: people.family_name_en,
  family_name_ar: people.family_name_ar,
  father_id: people.father_id,
  mother_id: people.mother_id,
  gender: people.gender,
  is_placeholder: people.is_placeholder,
  photo_url: people.photo_url,
  pos_x: people.pos_x,
  pos_y: people.pos_y,
} as const;

type SearchParams = Promise<{ a?: string | string[]; b?: string | string[] }>;

export async function generateMetadata(): Promise<Metadata> {
  const lang = await getLang();
  return {
    title: lang === "ar" ? "ما صلة القرابة بيننا؟ · شجرة العائلة" : "How are we related? · Big Fat Family Tree",
  };
}

/** A single query value, or null (arrays and empty strings are ignored). */
function single(v: string | string[] | undefined): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

export default async function RelationshipsPage({ searchParams }: { searchParams: SearchParams }) {
  const [lang, params, user] = await Promise.all([getLang(), searchParams, getSessionUser()]);
  const uid = user?.id;

  const [peopleRows, relRows, birthOrders] = await Promise.all([
    memberRead(
      uid,
      "relationships:people",
      (tx) => tx.select(TREE_COLUMNS).from(people).where(isNull(people.deleted_at)).orderBy(asc(people.given_en)),
      null,
    ),
    memberRead(uid, "relationships:links", (tx) => tx.select(relationshipColumns).from(relationships), null),
    memberRead(uid, "relationships:birth-order", (tx) => fetchBirthOrders(tx), new Map<string, number>()),
  ]);

  const tree = withBirthOrder(await withSignedPhotos(null, (peopleRows ?? []) as PersonInput[]), birthOrders);
  const links = (relRows ?? []) as RelationshipInput[];
  const { nodes, edges } = buildGraphElements(tree, links, lang);

  // Ids from the URL that don't match a real (named) person are ignored.
  const known = new Set(tree.filter((p) => !p.is_placeholder).map((p) => p.id));
  const pick = (v: string | string[] | undefined) => {
    const id = single(v);
    return id && known.has(id) ? id : null;
  };

  return (
    <RelationshipFinder
      people={tree}
      relationships={links}
      nodes={nodes}
      edges={edges}
      lang={lang}
      initialA={pick(params.a)}
      initialB={pick(params.b)}
    />
  );
}
