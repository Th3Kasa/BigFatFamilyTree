import { and, isNotNull, isNull } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { inSavepoint } from "@/lib/db/result";
import { people } from "@/lib/db/schema";

/**
 * Birth order set by hand (people.birth_order), as id → position (1 = oldest).
 * Read on its own (in a savepoint of the caller's transaction) so the pages keep
 * working, with the old name/date order, if the birth_order column is missing:
 * any error yields an empty map instead of failing the whole people query, and
 * leaves the caller's transaction usable.
 */
export async function fetchBirthOrders(tx: Tx): Promise<Map<string, number>> {
  const { data } = await inSavepoint(tx, (sp) =>
    sp
      .select({ id: people.id, birth_order: people.birth_order })
      .from(people)
      .where(and(isNotNull(people.birth_order), isNull(people.deleted_at))),
  );
  if (!data) return new Map();
  return new Map(data.flatMap((r) => (r.birth_order == null ? [] : [[r.id, r.birth_order] as const])));
}

/** Attach birth_order (null when not set) to each person row. */
export function withBirthOrder<T extends { id: string }>(rows: T[], orders: Map<string, number>): (T & { birth_order: number | null })[] {
  return rows.map((p) => ({ ...p, birth_order: orders.get(p.id) ?? null }));
}
