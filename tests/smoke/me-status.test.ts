// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

const { getSignedInUserId } = vi.hoisted(() => ({ getSignedInUserId: vi.fn() }));
vi.mock("@/lib/members/auth", () => ({ getSignedInUserId }));
const { checkLimit } = vi.hoisted(() => ({ checkLimit: vi.fn() }));
vi.mock("@/lib/ratelimit", () => ({ checkLimit }));

import { GET } from "@/app/api/me/status/route";
import { parseMyStatus } from "@/lib/members/status-poll";

const ME = "22222222-2222-4222-8222-222222222222";

/** A session client whose profiles query resolves to `result`; records the filters used. */
function signedIn(result: { data: unknown; error: { message: string } | null }) {
  const query = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.maybeSingle.mockResolvedValue(result);
  const supabase = { from: vi.fn(() => query) };
  getSignedInUserId.mockResolvedValue({ supabase, userId: ME });
  return { supabase, query };
}

beforeEach(() => {
  vi.clearAllMocks();
  checkLimit.mockResolvedValue({ success: true, limit: 60, remaining: 59, reset: 0 });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GET /api/me/status", () => {
  it("is a 429 for a caller over the rate limit, keyed on their own id", async () => {
    signedIn({ data: { role: "editor", approved_at: null, person_id: null }, error: null });
    checkLimit.mockResolvedValue({ success: false, limit: 60, remaining: 0, reset: 0 });
    const res = await GET();
    expect(res.status).toBe(429);
    expect(checkLimit).toHaveBeenCalledWith("generic", ME);
    expect(parseMyStatus(await res.json())).toBeNull();
  });

  it("is a 401 when signed out, with no status in the body", async () => {
    getSignedInUserId.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(parseMyStatus(await res.json())).toBeNull();
  });

  it("reads only the caller's own row and answers with exactly two booleans", async () => {
    const { supabase, query } = signedIn({
      data: { role: "member", approved_at: "2026-11-01T00:00:00Z", person_id: "p-1", full_name: "Should Not Leak" },
      error: null,
    });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toStrictEqual({ approved: true, linked: true });
    expect(supabase.from).toHaveBeenCalledWith("profiles");
    expect(query.eq).toHaveBeenCalledTimes(1);
    expect(query.eq).toHaveBeenCalledWith("id", ME);
  });

  it("says not approved and not linked for an account still waiting", async () => {
    signedIn({ data: { role: "member", approved_at: null, person_id: null }, error: null });
    expect(await (await GET()).json()).toStrictEqual({ approved: false, linked: false });
  });

  it("counts admins as approved, as the gate does", async () => {
    signedIn({ data: { role: "admin", approved_at: null, person_id: null }, error: null });
    expect(await (await GET()).json()).toStrictEqual({ approved: true, linked: false });
  });

  it("treats a missing row as not approved and not linked", async () => {
    signedIn({ data: null, error: null });
    expect(await (await GET()).json()).toStrictEqual({ approved: false, linked: false });
  });

  it("is a 503 (not a guess) when the profile can't be read", async () => {
    signedIn({ data: null, error: { message: "boom" } });
    const res = await GET();
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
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
