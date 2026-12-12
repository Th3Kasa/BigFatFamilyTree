import "server-only";
import { sql } from "drizzle-orm";
import { env } from "@/lib/env";
import { databaseFor, type Db, type Tx } from "./pool";
import { requireUuid } from "./ids";

export type { Tx } from "./pool";

// The privileged door: DATABASE_URL_SERVICE logs in as app_service (BYPASSRLS),
// which replaces Supabase's service_role. Server-only. Every call site keeps
// the reason it needed the service role before the migration (PIN sign-in
// lookups before a session exists, remembered devices, the family PIN, Drive
// tokens, upload sessions, admin account management); do not widen it.
//
// The guard triggers treat app_service as a backend role (is_backend_role(),
// db/bootstrap/post/04_is_backend_role.sql), exactly as they treated
// service_role. When there is an acting user, pass it: it is recorded as
// request.user_id (transaction-local) so audit triggers name the actor.

function serviceDb(): Db {
  return databaseFor("service", env().DATABASE_URL_SERVICE);
}

/**
 * Run `fn` in a transaction as app_service. `actorId` is the signed-in user
 * the work is done for (verified session, never the request), or null when
 * there is none yet (e.g. a PIN sign-in before the session exists).
 */
export function withService<T>(actorId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const actor = actorId === null ? "" : requireUuid(actorId, "withService");
  return serviceDb().transaction(async (tx) => {
    await tx.execute(sql`select set_config('request.user_id', ${actor}, true)`);
    return fn(tx);
  });
}

/**
 * The Drizzle instance Better Auth's adapter uses for its own four tables
 * (user, session, account, verification), which the authenticated/anon roles cannot touch.
 * src/lib/auth/server.ts is its only caller.
 */
export function serviceDbForAuth(): Db {
  return serviceDb();
}
