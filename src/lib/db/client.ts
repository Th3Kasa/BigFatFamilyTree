import "server-only";
import { sql } from "drizzle-orm";
import { env } from "@/lib/env";
import { databaseFor, type Tx } from "./pool";
import { requireUuid } from "./ids";

export type { Tx } from "./pool";

// The ONLY way the app reads or writes family data (architecture decision B,
// fail closed).
//
// DATABASE_URL logs in as app_login: LOGIN, NOINHERIT, a member of the
// NOLOGIN roles `authenticated` and `anon` only (Supabase's role names, so the
// restored grants and policies apply unchanged), so on its own it can read
// nothing. Each call below opens a transaction whose first statement switches
// to `authenticated` (or `anon` when there is no user) and records who is
// asking, both transaction-local (`is_local = true`), so nothing leaks to the
// next request that gets the same pooled connection:
//
//   select set_config('request.user_id', $1, true), set_config('role', 'authenticated', true)
//
// The restored RLS policies and SQL functions then run exactly as on Supabase:
// auth.uid() reads request.user_id (db/bootstrap/pre/03_auth_shim.sql). A query
// that skips this wrapper fails with "permission denied", by design.
//
// Never use session-level SET here: on a pooled connection it would outlive
// the request.

/** Statement timeout for member queries (Supabase's authenticated role had 8s). */
const STATEMENT_TIMEOUT = "15s";

function appDb() {
  return databaseFor("app", env().DATABASE_URL);
}

async function runAs<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  // Fixed literal, never user input: the role is chosen here, not by the caller.
  const role = userId === "" ? "anon" : "authenticated";
  return appDb().transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('request.user_id', ${userId}, true), set_config('role', ${role}, true), set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`,
    );
    return fn(tx);
  });
}

/**
 * Run `fn` as the signed-in member `userId` (RLS applies as that member).
 * `userId` must come from the verified session (src/lib/auth/session.ts), never
 * from the request; it is validated as a uuid and sent as a bind parameter.
 */
export function withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return runAs(requireUuid(userId, "withUser"), fn);
}

/**
 * Run `fn` with no user (auth.uid() is null, auth.role() is 'anon'): for the
 * few reads that are allowed before sign-in, and the health check. Every
 * family table's policies need a user, so this sees no family data.
 */
export function withAnon<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return runAs("", fn);
}
