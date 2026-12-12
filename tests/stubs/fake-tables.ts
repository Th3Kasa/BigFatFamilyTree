// An in-memory stand-in for the Drizzle transaction the server actions use
// (memberDb().run and withService callbacks), for tests of src/lib/actions/*.
//
// It understands only what those actions use:
//   select(fields?).from(t)[.where(p)][.orderBy(...)][.limit(n)]
//   insert(t).values(row | rows)[.returning(fields?) | .onConflictDoNothing({ target })]
//   update(t).set(values).where(p)[.returning(fields?)]
//   delete(t).where(p)[.returning(fields?)]
//   execute(sql`select public.fn(${a}, ${b})`)  -> options.call(fn, args)
//
// Row-level security is modelled the way Postgres applies it: an INSERT the
// policy refuses throws 42501, an UPDATE or DELETE quietly skips the rows it
// may not touch. Conditions come from the predicate versions of the
// drizzle-orm helpers below, which a test installs with:
//   vi.mock("drizzle-orm", async (orig) => ({ ...(await orig()), ...(await import("@/tests/stubs/fake-tables")).predicates }));
// This file must not import "drizzle-orm" itself (that import would be mocked).

import { attempt, type DbResult } from "@/lib/db/result";

export type Row = Record<string, unknown>;
export type Pred = (r: Row) => boolean;
type Column = { name: string };
type Table = Record<string, unknown>;
type Order = { col: Column; dir: 1 | -1 };
export type Op = "select" | "insert" | "update" | "delete" | "call";
export type LogEntry = { op: Op; table: string; rows: Row[]; args?: unknown[] };

const TABLE_NAME = Symbol.for("drizzle:Name");
const ENTITY_KIND = Symbol.for("drizzle:entityKind");

export function tableName(table: Table): string {
  const name = (table as Record<symbol, unknown>)[TABLE_NAME];
  if (typeof name !== "string") throw new Error("fake-tables: not a table");
  return name;
}

export const predicates = {
  eq: (col: Column, v: unknown): Pred => (r) => r[col.name] === v,
  ne: (col: Column, v: unknown): Pred => (r) => r[col.name] !== v,
  and: (...ps: Array<Pred | undefined>): Pred => (r) => ps.every((p) => !p || p(r)),
  or: (...ps: Array<Pred | undefined>): Pred => (r) => ps.some((p) => !!p && p(r)),
  inArray: (col: Column, values: unknown[]): Pred => (r) => values.includes(r[col.name]),
  isNull: (col: Column): Pred => (r) => r[col.name] == null,
  isNotNull: (col: Column): Pred => (r) => r[col.name] != null,
  lt: (col: Column, v: unknown): Pred => (r) => r[col.name] != null && String(r[col.name]) < String(v),
  asc: (col: Column): Order => ({ col, dir: 1 }),
  desc: (col: Column): Order => ({ col, dir: -1 }),
};

/** A Postgres error as the driver throws it (SQLSTATE on `.code`, RAISE hint on `.hint`). */
export function pgError(code: string, message: string, hint?: string): Error {
  return Object.assign(new Error(message), { code, hint });
}

/** The SQL function a `select public.fn(...)` calls, and its bound arguments in order. */
export function sqlCall(query: unknown): { fn: string; args: unknown[] } {
  let text = "";
  const args: unknown[] = [];
  const walk = (chunk: unknown) => {
    const kind = chunk && typeof chunk === "object" ? (chunk.constructor as unknown as Record<symbol, unknown>)[ENTITY_KIND] : null;
    if (kind === "StringChunk") text += (chunk as { value: string[] }).value.join("");
    else if (kind === "SQL") (chunk as { queryChunks: unknown[] }).queryChunks.forEach(walk);
    else if (kind === "Param") {
      args.push((chunk as { value: unknown }).value);
      text += "?";
    } else {
      args.push(chunk);
      text += "?";
    }
  };
  walk(query);
  const fn = /public\.([a-z_]+)\s*\(/.exec(text)?.[1];
  if (!fn) throw new Error(`fake-tables: not a function call: ${text}`);
  return { fn, args };
}

export type FakeOptions = {
  /** RLS stand-in: may the acting member write this row? Default: yes. */
  canWrite?: (table: string, row: Row, op: "insert" | "update" | "delete") => boolean;
  /** Make a statement fail: return the error to throw (e.g. pgError(...)), or nothing. */
  fail?: (table: string, op: Op) => unknown;
  /** tx.execute(): what the SQL function returns (rows), or throw to fail it. */
  call?: (fn: string, args: unknown[]) => Row[] | void | Promise<Row[] | void>;
  /** Database defaults (ids, timestamps) for an inserted row. */
  defaults?: (table: string, seq: number) => Row;
};

export function fakeDb(tables: Record<string, Row[]> = {}, opts: FakeOptions = {}) {
  const log: LogEntry[] = [];
  let seq = 0;
  const rowsOf = (table: Table) => (tables[tableName(table)] ??= []);
  const canWrite = (name: string, row: Row, op: "insert" | "update" | "delete") => opts.canWrite?.(name, row, op) ?? true;
  const failIf = (name: string, op: Op) => {
    const e = opts.fail?.(name, op);
    if (e) throw e;
  };
  const toColumns = (table: Table, values: Row): Row => {
    const out: Row = {};
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined) continue;
      out[(table[k] as Column | undefined)?.name ?? k] = v;
    }
    return out;
  };
  const project = (fields: Record<string, Column> | undefined, row: Row): Row => {
    if (!fields) return { ...row };
    const out: Row = {};
    for (const [alias, col] of Object.entries(fields)) out[alias] = row[col.name];
    return out;
  };
  const thenable = <T>(run: () => T) => ({
    then<R1 = T, R2 = never>(res?: (v: T) => R1 | PromiseLike<R1>, rej?: (e: unknown) => R2 | PromiseLike<R2>) {
      return Promise.resolve().then(run).then(res, rej);
    },
  });

  const tx = {
    async execute(query: unknown) {
      const { fn, args } = sqlCall(query);
      log.push({ op: "call", table: fn, rows: [], args });
      return { rows: (await opts.call?.(fn, args)) ?? [] };
    },
    select(fields?: Record<string, Column>) {
      return {
        from(table: Table) {
          const name = tableName(table);
          let where: Pred = () => true;
          let order: Order[] = [];
          let limit = Infinity;
          const q = {
            where: (p: Pred | undefined) => ((where = p ?? (() => true)), q),
            orderBy: (...specs: Array<Order | Column>) => (
              (order = specs.map((s) => ("dir" in s ? s : { col: s, dir: 1 as const }))), q
            ),
            limit: (n: number) => ((limit = n), q),
            ...thenable(() => {
              failIf(name, "select");
              const hit = rowsOf(table).filter(where);
              for (const o of [...order].reverse()) {
                hit.sort((a, b) => (String(a[o.col.name]) < String(b[o.col.name]) ? -o.dir : String(a[o.col.name]) > String(b[o.col.name]) ? o.dir : 0));
              }
              const out = hit.slice(0, limit);
              log.push({ op: "select", table: name, rows: out });
              return out.map((r) => project(fields, r));
            }),
          };
          return q;
        },
      };
    },
    insert(table: Table) {
      const name = tableName(table);
      return {
        values(values: Row | Row[]) {
          const incoming = (Array.isArray(values) ? values : [values]).map((v) => toColumns(table, v));
          const run = (conflict?: Column | Column[]) => {
            failIf(name, "insert");
            const keys = conflict ? (Array.isArray(conflict) ? conflict : [conflict]).map((c) => c.name) : null;
            const added: Row[] = [];
            for (const v of incoming) {
              if (keys && rowsOf(table).some((r) => keys.every((k) => r[k] === v[k]))) continue;
              const row = { ...(opts.defaults?.(name, ++seq) ?? { id: `${name}-${seq}` }), ...v };
              if (!canWrite(name, row, "insert")) {
                throw pgError("42501", `new row violates row-level security policy for table "${name}"`);
              }
              added.push(row);
            }
            rowsOf(table).push(...added);
            log.push({ op: "insert", table: name, rows: added });
            return added;
          };
          return {
            returning: (fields?: Record<string, Column>) => thenable(() => run().map((r) => project(fields, r))),
            onConflictDoNothing: (o?: { target?: Column | Column[] }) => thenable(() => void run(o?.target)),
            ...thenable(() => void run()),
          };
        },
      };
    },
    update(table: Table) {
      const name = tableName(table);
      return {
        set(values: Row) {
          return {
            where(p: Pred) {
              const run = () => {
                failIf(name, "update");
                const hit = rowsOf(table).filter(p).filter((r) => canWrite(name, r, "update"));
                for (const r of hit) Object.assign(r, toColumns(table, values));
                log.push({ op: "update", table: name, rows: hit.map((r) => ({ ...r })) });
                return hit;
              };
              return {
                returning: (fields?: Record<string, Column>) => thenable(() => run().map((r) => project(fields, r))),
                ...thenable(() => void run()),
              };
            },
          };
        },
      };
    },
    delete(table: Table) {
      const name = tableName(table);
      return {
        where(p: Pred) {
          const run = () => {
            failIf(name, "delete");
            const all = rowsOf(table);
            const hit = all.filter(p).filter((r) => canWrite(name, r, "delete"));
            tables[name] = all.filter((r) => !hit.includes(r));
            log.push({ op: "delete", table: name, rows: hit });
            return hit;
          };
          return {
            returning: (fields?: Record<string, Column>) => thenable(() => run().map((r) => project(fields, r))),
            ...thenable(() => void run()),
          };
        },
      };
    },
  };

  /** Writes (insert/update/delete/call) logged so far, optionally for one table or function. */
  const writes = (table?: string) => log.filter((e) => e.op !== "select" && (!table || e.table === table));
  return { tx, log, tables, writes };
}

export type FakeDb = ReturnType<typeof fakeDb>;

/**
 * What memberDb() returns, over a fake transaction: `run` gives `{ data, error }`
 * exactly as the real one does (src/lib/db/result.ts attempt()).
 */
export function fakeMember(userId: string | null, tx: unknown) {
  return {
    userId,
    run: <T>(fn: (tx: never) => Promise<T>): Promise<DbResult<T>> => attempt(() => fn(tx as never)),
  };
}
