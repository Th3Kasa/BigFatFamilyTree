// A tiny in-memory stand-in for the Drizzle transaction used by server code
// under test (withService / withUser callbacks). It understands only what the
// tested modules use: select().from().where().limit(), insert().values()
// [.returning() | .onConflictDoNothing() | .onConflictDoUpdate()],
// update().set().where()[.returning()], delete().where()[.returning()].
//
// Conditions come from the predicate versions of eq/ne/and/inArray/isNull
// below, which a test installs with:
//   vi.mock("drizzle-orm", async (orig) => ({ ...(await orig()), ...(await import("@/tests/stubs/fake-drizzle")).predicates }));
// This file must not import "drizzle-orm" itself (that import would be mocked).

export type Row = Record<string, unknown>;
export type Pred = (r: Row) => boolean;
type Column = { name: string };
type Table = Record<string, unknown>;

const TABLE_NAME = Symbol.for("drizzle:Name");

export function tableName(table: Table): string {
  const name = (table as Record<symbol, unknown>)[TABLE_NAME];
  if (typeof name !== "string") throw new Error("fake-drizzle: not a table");
  return name;
}

/** JS property keys of an insert/update payload mapped to the table's column names. */
function toColumns(table: Table, values: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(values)) {
    const col = table[k] as Column | undefined;
    out[col?.name ?? k] = v;
  }
  return out;
}

function project(fields: Record<string, Column> | undefined, row: Row): Row {
  if (!fields) return { ...row };
  const out: Row = {};
  for (const [alias, col] of Object.entries(fields)) out[alias] = row[col.name];
  return out;
}

export const predicates = {
  eq: (col: Column, v: unknown): Pred => (r) => r[col.name] === v,
  ne: (col: Column, v: unknown): Pred => (r) => r[col.name] !== v,
  and: (...ps: Array<Pred | undefined>): Pred => (r) => ps.every((p) => !p || p(r)),
  inArray: (col: Column, values: unknown[]): Pred => (r) => values.includes(r[col.name]),
  isNull: (col: Column): Pred => (r) => r[col.name] == null,
};

export type FakeDb = Record<string, Row[]>;

/**
 * A transaction over `db` (table name -> rows). `defaults(table)` supplies
 * database defaults (ids, timestamps) for inserted rows.
 */
export function fakeTx(
  db: FakeDb,
  defaults: (table: string) => Row = () => ({}),
  /** Raw SQL (tx.execute): return rows, or throw to simulate a database error. */
  execute: (query: unknown) => Row[] | Promise<Row[]> = () => [],
) {
  const rows = (table: Table) => (db[tableName(table)] ??= []);

  const thenable = <T>(run: () => T) => ({
    then<R1 = T, R2 = never>(res?: (v: T) => R1 | PromiseLike<R1>, rej?: (e: unknown) => R2 | PromiseLike<R2>) {
      return Promise.resolve().then(run).then(res, rej);
    },
  });

  return {
    execute: async (query: unknown) => ({ rows: await execute(query) }),
    select(fields?: Record<string, Column>) {
      return {
        from(table: Table) {
          let where: Pred = () => true;
          let limit = Infinity;
          const q = {
            where: (p: Pred | undefined) => ((where = p ?? (() => true)), q),
            limit: (n: number) => ((limit = n), q),
            ...thenable(() => rows(table).filter(where).slice(0, limit).map((r) => project(fields, r))),
          };
          return q;
        },
      };
    },
    insert(table: Table) {
      return {
        values(values: Row) {
          const insert = () => {
            const row = { ...defaults(tableName(table)), ...toColumns(table, values) };
            rows(table).push(row);
            return row;
          };
          return {
            returning: (fields?: Record<string, Column>) => thenable(() => [project(fields, insert())]),
            onConflictDoNothing: (opts?: { target?: Column }) =>
              thenable(() => {
                const key = opts?.target?.name;
                const incoming = toColumns(table, values);
                if (key && rows(table).some((r) => r[key] === incoming[key])) return;
                insert();
              }),
            onConflictDoUpdate: (opts: { target: Column; set: Row }) =>
              thenable(() => {
                const incoming = toColumns(table, values);
                const hit = rows(table).find((r) => r[opts.target.name] === incoming[opts.target.name]);
                if (hit) Object.assign(hit, toColumns(table, opts.set));
                else insert();
              }),
            ...thenable(() => void insert()),
          };
        },
      };
    },
    update(table: Table) {
      return {
        set(values: Row) {
          return {
            where(p: Pred) {
              const run = () => {
                const hit = rows(table).filter(p);
                for (const r of hit) Object.assign(r, toColumns(table, values));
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
      return {
        where(p: Pred) {
          const run = () => {
            const name = tableName(table);
            const all = rows(table);
            const hit = all.filter(p);
            db[name] = all.filter((r) => !hit.includes(r));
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
}
