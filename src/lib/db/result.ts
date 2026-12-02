import type { Tx } from "./pool";
import { errorMessage, pgError, type PgErrorInfo } from "./errors";

// supabase-js never threw: a failed query resolved to { data: null, error }
// and the callers branch on `error`. Drizzle throws instead. These two helpers
// give converted code the old shape back, so every caller's error handling
// (messages, fallbacks, "nothing changed" checks) stays exactly as it was.

/** A database error as callers used to see it: SQLSTATE, RAISE hint and the Postgres message. */
export type DbError = PgErrorInfo;

export type DbResult<T> = { data: T; error: null } | { data: null; error: DbError };

/** Not a Postgres error (connection lost, timeout): no driver or query text reaches the caller. */
const CONNECTION_ERROR: DbError = { code: null, hint: null, constraint: null, message: "Database unavailable" };

/**
 * Run `fn`; a thrown database or connection error becomes `{ data: null, error }`.
 * The error's message is the Postgres message (what PostgREST returned), never
 * Drizzle's "Failed query: … params: …" text, which carries bound values.
 * Never wrap redirect()/notFound(): their throws would be swallowed.
 */
export async function attempt<T>(fn: () => Promise<T>): Promise<DbResult<T>> {
  try {
    return { data: await fn(), error: null };
  } catch (e) {
    const pg = pgError(e);
    if (pg) return { data: null, error: pg };
    console.error("[db] query failed:", errorMessage(e));
    return { data: null, error: CONNECTION_ERROR };
  }
}

/**
 * Run `fn` in a savepoint of `tx`: when it fails, only its own statements are
 * rolled back and the caller's transaction stays usable (a failed statement
 * otherwise aborts every later one). Sequential use only: never start two of
 * these on the same transaction at once (e.g. inside Promise.all).
 */
export function inSavepoint<T>(tx: Tx, fn: (sp: Tx) => Promise<T>): Promise<DbResult<T>> {
  return attempt(() => tx.transaction(fn));
}
