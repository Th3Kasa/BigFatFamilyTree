import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { canEditPerson, fetchEditableScope } from "./edit-scope";
import { fetchBirthOrders } from "./birth-order";

const dialect = new PgDialect();
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

/**
 * A member transaction: raw SQL answers `result` (or throws it), and the
 * helpers must run inside a savepoint (tx.transaction) so a failure leaves the
 * caller's transaction usable.
 */
function memberTx(result: unknown) {
  const seen: { sql: string; params: unknown[] }[] = [];
  const sp = {
    execute: async (q: SQL) => {
      const { sql, params } = dialect.sqlToQuery(q);
      seen.push({ sql, params });
      if (result instanceof Error) throw result;
      return { rows: result };
    },
    select: () => ({
      from: () => ({
        where: async () => {
          if (result instanceof Error) throw result;
          return result;
        },
      }),
    }),
  };
  const tx = { transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(sp)) };
  return { tx: tx as never, seen, savepoints: tx.transaction };
}

const pgFailure = (code: string, message: string) => Object.assign(new Error("Failed query"), { cause: { code, message } });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("fetchEditableScope", () => {
  it("admins edit everyone and viewers nobody, without asking the database", async () => {
    const t = memberTx([]);
    expect(await fetchEditableScope(t.tx, "admin")).toBe("all");
    expect(await fetchEditableScope(t.tx, "viewer")).toEqual([]);
    expect(await fetchEditableScope(t.tx, null)).toEqual([]);
    expect(t.seen).toEqual([]);
  });

  it("editors get the ids the database function returns, in a savepoint", async () => {
    const t = memberTx([{ ids: [P1, P2] }]);
    expect(await fetchEditableScope(t.tx, "editor")).toEqual([P1, P2]);
    expect(t.seen[0].sql).toBe("select public.my_editable_person_ids() as ids");
    expect(t.savepoints).toHaveBeenCalledTimes(1);
  });

  it("a null answer means everyone; a failure means nobody (the database is the real gate)", async () => {
    expect(await fetchEditableScope(memberTx([{ ids: null }]).tx, "editor")).toBe("all");
    expect(await fetchEditableScope(memberTx(pgFailure("42883", "function does not exist")).tx, "editor")).toEqual([]);
  });
});

describe("canEditPerson", () => {
  it("asks can_edit_person with the id as a bind parameter", async () => {
    const t = memberTx([{ ok: true }]);
    expect(await canEditPerson(t.tx, "editor", P1)).toBe(true);
    expect(t.seen[0]).toEqual({ sql: "select public.can_edit_person($1::uuid) as ok", params: [P1] });
  });

  it("is false on no, null, or a database error; admins yes, viewers no", async () => {
    expect(await canEditPerson(memberTx([{ ok: false }]).tx, "editor", P1)).toBe(false);
    expect(await canEditPerson(memberTx([{ ok: null }]).tx, "editor", P1)).toBe(false);
    expect(await canEditPerson(memberTx(pgFailure("22P02", "invalid input syntax for type uuid")).tx, "editor", "x")).toBe(false);
    expect(await canEditPerson(memberTx([]).tx, "admin", P1)).toBe(true);
    expect(await canEditPerson(memberTx([]).tx, "viewer", P1)).toBe(false);
  });
});

describe("fetchBirthOrders", () => {
  it("maps id -> birth order", async () => {
    const t = memberTx([
      { id: P1, birth_order: 1 },
      { id: P2, birth_order: 2 },
    ]);
    expect(await fetchBirthOrders(t.tx)).toEqual(
      new Map([
        [P1, 1],
        [P2, 2],
      ]),
    );
    expect(t.savepoints).toHaveBeenCalledTimes(1);
  });

  it("an error (e.g. the column is missing) gives an empty map, not a failed page", async () => {
    expect(await fetchBirthOrders(memberTx(pgFailure("42703", "column does not exist")).tx)).toEqual(new Map());
  });
});
