import "server-only";
import { people, relationships } from "@/lib/db/schema";

// Drizzle select maps for the people/relationship columns the pages read.
// Keys are the column names, so rows keep the shape the pages had with
// supabase-js `.select("…")`.

/** id + the four name parts: pickers and name lookups. */
export const nameColumns = {
  id: people.id,
  given_en: people.given_en,
  given_ar: people.given_ar,
  family_name_en: people.family_name_en,
  family_name_ar: people.family_name_ar,
} as const;

/** The people directory card (/people). */
export const directoryColumns = {
  id: people.id,
  slug: people.slug,
  given_en: people.given_en,
  given_ar: people.given_ar,
  family_name_en: people.family_name_en,
  family_name_ar: people.family_name_ar,
  photo_url: people.photo_url,
  gender: people.gender,
  birth_date: people.birth_date,
  death_date: people.death_date,
} as const;

/**
 * The columns the full tree needs (= TREE_COLUMNS in src/lib/people/tree-columns.ts):
 * its canvas and its printed PDF always lay out from the same data.
 */
export const treeColumns = {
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
  birth_date: people.birth_date,
  death_date: people.death_date,
  created_by: people.created_by,
} as const;

/** What the graph, kinship and family views need of each relationship. */
export const relationshipColumns = {
  id: relationships.id,
  person_a_id: relationships.person_a_id,
  person_b_id: relationships.person_b_id,
  type: relationships.type,
  status: relationships.status,
  order_index: relationships.order_index,
} as const;
