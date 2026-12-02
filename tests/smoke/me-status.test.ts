// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

import type { FakeDb } from "@/tests/stubs/fake-drizzle";

const { getSignedInUserId } = vi.hoisted(() => ({ getSignedInUserId: vi.fn() }));
vi.mock("@/lib/members/auth", () => ({ getSignedInUserId }));
const { checkLimit } = vi.hoisted(() => ({ checkLimit: vi.fn() }));
vi.mock("@/lib/ratelimit", () => ({ checkLimit }));

// The profile read runs as the caller (withUser) over an in-memory table.
const db: FakeDb = {};
const state = vi.hoisted(() => ({ down: false, asUser: [] as string[] }));
vi.mock("drizzle-orm", async (orig) => ({
  ...(await orig<typeof import("drizzle-orm")>()),
  ...(await import("@/tests/stubs/fake-drizzle")).predicates,
}));
vi.mock("@/lib/db/client", async () => {
  const { fakeTx } = await import("@/tests/stubs/fake-drizzle");
  return {
    withUser: async (userId: string, fn: (tx: unknown) => Promise<unknown>) => {
      state.asUser.push(userId);
      if (state.down) throw Object.assign(new Error("Failed query: select … params: secret"), { cause: { code: "08006", message: "connection failure" } });
      return fn(fakeTx(db));
    },
  };
});

import { GET } from "@/app/api/me/status/route";
import { parseMyStatus } from "@/lib/members/status-poll";

const ME = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

/** Signed in as ME; `mine` is ME's profile row (null = no row). Another member's row is always there. */
function signedIn(mine: Record<string, unknown> | null) {
  db.profiles = [
    { id: OTHER, role: "admin", approved_at: "2026-01-01T00:00:00+00:00", person_id: "p-other", full_name: "Someone Else" },
    ...(mine ? [{ id: ME, ...mine }] : []),
  ];
  getSignedInUserId.mockResolvedValue({ userId: ME });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.down = false;
  state.asUser = [];
  checkLimit.mockResolvedValue({ success: true, limit: 60, remaining: 59, reset: 0 });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GET /api/me/status", () => {
  it("is a 429 for a caller over the rate limit, keyed on their own id", async () => {
    signedIn({ role: "editor", approved_at: null, person_id: null });
    checkLimit.mockResolvedValue({ success: false, limit: 60, remaining: 0, reset: 0 });
    const res = await GET();
    expect(res.status).toBe(429);
    expect(checkLimit).toHaveBeenCalledWith("generic", ME);
    expect(parseMyStatus(await res.json())).toBeNull();
    expect(state.asUser).toEqual([]);
  });

  it("is a 401 when signed out, with no status in the body", async () => {
    getSignedInUserId.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(parseMyStatus(await res.json())).toBeNull();
  });

  it("reads only the caller's own row, as the caller, and answers with exactly two booleans", async () => {
    signedIn({ role: "member", approved_at: "2026-11-01T00:00:00Z", person_id: "p-1", full_name: "Should Not Leak" });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toStrictEqual({ approved: true, linked: true });
    // RLS applies as the caller (never the service role), and the filter is their own id.
    expect(state.asUser).toEqual([ME]);
  });

  it("is not fooled by another member's row", async () => {
    signedIn(null);
    expect(await (await GET()).json()).toStrictEqual({ approved: false, linked: false });
  });

  it("says not approved and not linked for an account still waiting", async () => {
    signedIn({ role: "member", approved_at: null, person_id: null });
    expect(await (await GET()).json()).toStrictEqual({ approved: false, linked: false });
  });

  it("counts admins as approved, as the gate does", async () => {
    signedIn({ role: "admin", approved_at: null, person_id: null });
    expect(await (await GET()).json()).toStrictEqual({ approved: true, linked: false });
  });

  it("treats a missing row as not approved and not linked", async () => {
    signedIn(null);
    expect(await (await GET()).json()).toStrictEqual({ approved: false, linked: false });
  });

  it("is a 503 (not a guess) when the profile can't be read", async () => {
    signedIn({ role: "member", approved_at: null, person_id: null });
    state.down = true;
    const res = await GET();
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toStrictEqual({ error: "unavailable" });
    // The log line carries the Postgres code, never the query's bound values.
    const logged = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().join(" ");
    expect(logged).toContain("08006");
    expect(logged).not.toContain("secret");
  });
});

describe("parseMyStatus", () => {
  it("keeps only the two booleans", () => {
    expect(parseMyStatus({ approved: true, linked: false, extra: 1 })).toStrictEqual({ approved: true, linked: false });
  });
  it.each([null, "x", {}, { approved: "yes", linked: false }, { approved: true }])("rejects %j", (body) => {
    expect(parseMyStatus(body)).toBeNull();
  });
});
