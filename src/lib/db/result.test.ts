import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "11111111-1111-4111-8111-111111111111";

const m = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  calls: [] as string[],
}));

vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => m.user }));
vi.mock("./client", () => ({
  withUser: async (userId: string, fn: (tx: unknown) => Promise<unknown>) => {
    m.calls.push(`user:${userId}`);
    return fn({});
  },
  withAnon: async (fn: (tx: unknown) => Promise<unknown>) => {
    m.calls.push("anon");
    return fn({});
  },
}));

import { attempt, inSavepoint } from "./result";
import { memberDb } from "./member";

/** What Drizzle throws: its own message carries the query and bound values; the Postgres error is the cause. */
function drizzleError(cause: Record<string, unknown>) {
  return Object.assign(new Error("Failed query: insert into people ... params: secret-value"), { cause });
}

beforeEach(() => {
  m.user = null;
  m.calls = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("attempt", () => {
  it("passes data through", async () => {
    expect(await attempt(async () => [1, 2])).toEqual({ data: [1, 2], error: null });
  });

  it("returns the Postgres code, hint and message, never Drizzle's query text", async () => {
    const r = await attempt(async () => {
      throw drizzleError({ code: "P0001", hint: "out_of_scope_link", message: "Not your family" });
    });
    expect(r).toEqual({ data: null, error: { code: "P0001", hint: "out_of_scope_link", constraint: null, message: "Not your family" } });
    expect(JSON.stringify(r)).not.toContain("secret-value");
  });

  it("turns a connection failure into a plain error without details", async () => {
    const r = await attempt(async () => {
      throw new TypeError("fetch failed: wss://user:pw@host");
    });
    expect(r.data).toBeNull();
    expect(r.error).toEqual({ code: null, hint: null, constraint: null, message: "Database unavailable" });
  });
});

describe("inSavepoint", () => {
  it("runs fn in a nested transaction (savepoint) and reports its error", async () => {
    const sp = { id: "savepoint" };
    const tx = { transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(sp)) };
    expect(await inSavepoint(tx as never, async (t) => t)).toEqual({ data: sp, error: null });
    tx.transaction.mockRejectedValueOnce(drizzleError({ code: "42501", message: "permission denied" }));
    const r = await inSavepoint(tx as never, async () => 1);
    expect(r.error?.code).toBe("42501");
  });
});

describe("memberDb", () => {
  it("runs as the signed-in member, one transaction per run()", async () => {
    m.user = { id: ME, email: "a@b.test" };
    const db = await memberDb();
    expect(db.userId).toBe(ME);
    await db.run(async () => 1);
    await db.run(async () => 2);
    expect(m.calls).toEqual([`user:${ME}`, `user:${ME}`]);
  });

  it("runs as anon when signed out, like the old cookie client", async () => {
    const db = await memberDb();
    expect(db.userId).toBeNull();
    expect(await db.run(async () => "x")).toEqual({ data: "x", error: null });
    expect(m.calls).toEqual(["anon"]);
  });

  it("reports errors as { data: null, error }", async () => {
    m.user = { id: ME, email: "a@b.test" };
    const db = await memberDb();
    const r = await db.run(async () => {
      throw drizzleError({ code: "23505", message: "duplicate key" });
    });
    expect(r).toEqual({ data: null, error: { code: "23505", hint: null, constraint: null, message: "duplicate key" } });
  });
});
