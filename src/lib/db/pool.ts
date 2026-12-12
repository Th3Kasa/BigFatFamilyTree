import "server-only";
import { Pool } from "@neondatabase/serverless";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";

// One WebSocket Pool per connection string per server process (kept on
// globalThis so dev hot reloads don't open a new pool each time). Both point at
// Neon's pooled endpoint; every app query runs inside a short transaction
// (src/lib/db/client.ts, src/lib/db/service.ts), which is what that pooler expects.

export type Db = NeonDatabase<typeof schema>;
/** A Drizzle transaction handle: what withUser / withAnon / withService pass to their callback. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

type Registry = Map<string, { pool: Pool; db: Db }>;
const g = globalThis as typeof globalThis & { __bfftDbPools?: Registry };

export function databaseFor(label: "app" | "service", connectionString: string): Db {
  if (typeof WebSocket === "undefined") {
    throw new Error("The Neon driver needs a global WebSocket (Node.js 22 or newer).");
  }
  const registry = (g.__bfftDbPools ??= new Map());
  const existing = registry.get(label);
  if (existing) return existing.db;
  const pool = new Pool({
    connectionString,
    // Small: serverless instances are many; the Neon pooler multiplexes them.
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
  // An idle client dropping (Neon scale-to-zero, network blip) must not crash the process.
  pool.on("error", (err: Error) => console.error(`[db:${label}] idle client error:`, err.message));
  const db = drizzle({ client: pool, schema });
  registry.set(label, { pool, db });
  return db;
}

/** Close every pool (tests and scripts only). */
export async function closeAllPools(): Promise<void> {
  const registry = g.__bfftDbPools;
  if (!registry) return;
  await Promise.all([...registry.values()].map(({ pool }) => pool.end().catch(() => {})));
  registry.clear();
}
