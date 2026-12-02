import { beforeEach, describe, expect, test, vi } from "vitest";

// Each read resolves to rows, or rejects (a database error, which Drizzle throws).
type Read = unknown[] | Error;

const m = vi.hoisted(() => ({
  asUser: [] as string[],
  reads: [] as string[],
  profile: [] as unknown[] | Error,
  me: [] as unknown[] | Error,
  everyone: [] as unknown[] | Error,
  relationships: [] as unknown[] | Error,
}));

const settle = (r: Read) => (r instanceof Error ? Promise.reject(r) : Promise.resolve(r));

vi.mock("@/lib/db/client", () => ({
  withUser: async (userId: string, fn: (tx: unknown) => Promise<unknown>) => {
    m.asUser.push(userId);
    const tx = {
      select: () => ({
        from: (table: Record<symbol, unknown>) => {
          const name = table[Symbol.for("drizzle:Name")] as string;
          const q = {
            where: () => q,
            // A single-row read is the account's own lookup; an ordered list is the whole tree.
            limit: () => {
              const key = name === "profiles" ? "profile" : "me";
              m.reads.push(key);
              return settle(m[key]);
            },
            orderBy: () => {
              m.reads.push("everyone");
              return settle(m.everyone);
            },
            then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
              m.reads.push(name);
              return settle(m.relationships).then(res, rej);
            },
          };
          return q;
        },
      }),
    };
    return fn(tx);
  },
}));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: () => getSessionUser() }));
vi.mock("@/lib/people/birth-order", () => ({
  fetchBirthOrders: async () => new Map(),
  withBirthOrder: <T,>(rows: T[]) => rows,
}));
vi.mock("@/lib/storage/photos", () => ({ withSignedPhotos: async <T,>(_: unknown, rows: T[]) => rows }));

const getSessionUser = vi.fn();

import { loadTreeForExport } from "./tree-export";

const treeWasRead = () => m.reads.includes("relationships") || m.reads.includes("everyone");

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  getSessionUser.mockResolvedValue({ id: "u1", email: "u1@example.com" });
  m.asUser = [];
  m.reads = [];
  m.profile = [{ person_id: "p1" }];
  m.me = [{ id: "p1" }];
  m.everyone = [{ id: "p1" }];
  m.relationships = [{ id: "r1" }];
});

describe("loadTreeForExport", () => {
  test("no session: nothing, not even a query", async () => {
    getSessionUser.mockResolvedValue(null);
    expect(await loadTreeForExport()).toEqual({ ok: false, reason: "failed" });
    expect(m.asUser).toEqual([]);
  });

  test("an account not linked to the tree gets no family data", async () => {
    m.profile = [{ person_id: null }];
    expect(await loadTreeForExport()).toEqual({ ok: false, reason: "not-linked" });
    expect(treeWasRead()).toBe(false);
  });

  test("an account whose person can't be read (unapproved, or removed) gets no family data", async () => {
    m.me = [];
    expect(await loadTreeForExport()).toEqual({ ok: false, reason: "not-linked" });
    expect(treeWasRead()).toBe(false);
  });

  test("a linked member gets everyone on the tree, read as themselves", async () => {
    expect(await loadTreeForExport()).toEqual({ ok: true, people: [{ id: "p1" }], relationships: [{ id: "r1" }] });
    expect(m.asUser).toEqual(["u1"]);
  });

  test("a database hiccup is never reported as not being linked", async () => {
    m.profile = new Error("boom");
    expect(await loadTreeForExport()).toEqual({ ok: false, reason: "failed" });
    m.profile = [{ person_id: "p1" }];
    m.me = new Error("boom");
    expect(await loadTreeForExport()).toEqual({ ok: false, reason: "failed" });
    expect(treeWasRead()).toBe(false);
  });

  test("a failed tree read is reported, never shown as an empty tree", async () => {
    m.everyone = new Error("boom");
    expect(await loadTreeForExport()).toEqual({ ok: false, reason: "failed" });
    m.everyone = [{ id: "p1" }];
    m.relationships = new Error("boom");
    expect(await loadTreeForExport()).toEqual({ ok: false, reason: "failed" });
  });
});
