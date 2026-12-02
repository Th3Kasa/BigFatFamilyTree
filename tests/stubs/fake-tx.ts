// A scripted stand-in for a member's Drizzle transaction, for helpers that
// take `tx` and read in savepoints (tx.transaction). Reads answer per table,
// in call order; raw SQL (tx.execute) answers by the first matching pattern.
// An Error answer is a database error (Drizzle throws; the cause carries the
// Postgres code). Records what was read, the SQL run and the savepoints.
// Must not import "drizzle-orm" at module level (tests may mock it).

type Answer = unknown[] | Error;

const TABLE_NAME = Symbol.for("drizzle:Name");

export function pgFailure(code = "42P01", message = "relation does not exist", hint?: string): Error {
  return Object.assign(new Error("Failed query: select … params: …"), { cause: { code, message, hint } });
}

export function scriptedTx(opts: {
  reads?: Record<string, Answer[]>;
  /** Consume `reads` in place (one script across several transactions) instead of a copy. */
  shareQueues?: boolean;
  sql?: Array<[RegExp, Answer]>;
  /** Turns a Drizzle SQL object into text (pass `(q) => new PgDialect().sqlToQuery(q)`). */
  render: (q: unknown) => { sql: string; params: unknown[] };
}) {
  const reads: string[] = [];
  const executed: { sql: string; params: unknown[] }[] = [];
  const queues = opts.shareQueues ? (opts.reads ?? {}) : Object.fromEntries(Object.entries(opts.reads ?? {}).map(([k, v]) => [k, [...v]]));

  const settle = (a: Answer | undefined) => (a instanceof Error ? Promise.reject(a) : Promise.resolve(a ?? []));
  const next = (table: string) => {
    reads.push(table);
    return settle(queues[table]?.shift());
  };

  const tx: Record<string, unknown> = {
    select: () => ({
      from: (t: Record<symbol, unknown>) => {
        const name = t[TABLE_NAME] as string;
        let started: Promise<unknown> | null = null;
        const run = () => (started ??= next(name));
        const q: Record<string, unknown> = {
          where: () => q,
          orderBy: () => q,
          limit: () => run(),
          then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => run().then(res, rej),
        };
        return q;
      },
    }),
    execute: async (query: unknown) => {
      const r = opts.render(query);
      executed.push(r);
      const hit = (opts.sql ?? []).find(([re]) => re.test(r.sql));
      return { rows: await settle(hit?.[1]) };
    },
  };
  const savepoints = { count: 0 };
  tx.transaction = async (fn: (t: unknown) => Promise<unknown>) => {
    savepoints.count++;
    return fn(tx);
  };
  return { tx: tx as never, reads, executed, savepoints };
}
