import "server-only";
import { unstable_rethrow } from "next/navigation";
import { withUser, type Tx } from "@/lib/db/client";
import { errorMessage } from "@/lib/db/errors";

// Page reads with the semantics the pages had under supabase-js.
//
// A supabase-js query never threw: on a database error it resolved to
// { data: null, error }, and the pages used `data ?? …`. Drizzle throws, and
// inside one transaction a failed statement aborts every later one. So each
// read a page makes runs in its OWN transaction (as each PostgREST request
// did), in parallel as before, and an error gives the page the same empty
// value it used to get.

/**
 * Run `read`; on any error log a short message (SQLSTATE + text, never bound
 * parameters) and return `fallback`. Next.js control flow thrown inside
 * (redirect(), notFound()) is passed through, not swallowed.
 */
export async function softRead<T>(label: string, read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch (e) {
    unstable_rethrow(e);
    console.error(`[${label}] read failed:`, errorMessage(e));
    return fallback;
  }
}

/**
 * One read as the signed-in member `userId` (RLS applies, as with the user's
 * Supabase session), in its own transaction, never throwing.
 *
 * No user: the old pages queried with the anonymous client, and every family
 * table's policies need a user, so they got nothing back. The read is skipped
 * and the page gets `fallback`, the same empty value.
 */
export function memberRead<T>(
  userId: string | null | undefined,
  label: string,
  /** Gets the transaction and the (non-empty) member id. */
  fn: (tx: Tx, userId: string) => Promise<T>,
  fallback: T,
): Promise<T> {
  if (!userId) return Promise.resolve(fallback);
  return softRead(label, () => withUser(userId, (tx) => fn(tx, userId)), fallback);
}

/** The only row, or null: `.maybeSingle()` / `.single()` on a primary or unique key. */
export function firstOrNull<T>(rows: readonly T[]): T | null {
  return rows.length === 1 ? rows[0] : null;
}
