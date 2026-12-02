import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { pgFailure, scriptedTx } from "@/tests/stubs/fake-tx";

const ME = "11111111-1111-4111-8111-111111111111";
const P1 = "22222222-2222-4222-8222-222222222222";
const P2 = "33333333-3333-4333-8333-333333333333";

const m = vi.hoisted(() => ({ authStatus: vi.fn(), user: null as { id: string; email: string } | null }));
vi.mock("./account-admin", () => ({ memberAuthStatus: m.authStatus }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => m.user }));

import { searchClaimCandidates } from "./search";
import { loadWelcomeData } from "./welcome-data";
import { countPendingLinkRequests, countPendingMembers, loadMembersAdminData } from "./admin-data";
import { ClaimSearchLimitError } from "./claim-query";
import { getViewer } from "@/lib/timeline/viewer";

const dialect = new PgDialect();
const render = (q: unknown) => dialect.sqlToQuery(q as SQL);
const claimRow = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  given_en: "Omar",
  given_ar: null,
  family_name_en: "Morkos",
  family_name_ar: null,
  birth_year: 1990,
  father_name_en: null,
  father_name_ar: null,
  mother_name_en: null,
  mother_name_ar: null,
  dob_match: "none",
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.authStatus.mockResolvedValue([]);
  m.user = null;
});

describe("searchClaimCandidates", () => {
  it("calls search_people_for_claim with bind parameters and marks claimed people", async () => {
    const t = scriptedTx({
      render,
      sql: [
        [/search_people_for_claim/, [claimRow(P1), claimRow(P2)]],
        [/claimed_person_ids/, [{ id: P2 }]],
      ],
    });
    const found = await searchClaimCandidates(t.tx, { query: "  Omar Morkos ", dob: "1990-05-01" });
    expect(found.map((c) => [c.id, c.claimed])).toEqual([
      [P1, false],
      [P2, true],
    ]);
    expect(t.executed[0]).toMatchObject({ sql: "select * from public.search_people_for_claim($1::text, $2::date)", params: ["Omar Morkos", "1990-05-01"] });
    expect(t.savepoints.count).toBe(2);
  });

  it("throws ClaimSearchLimitError at the daily limit; any other error gives no results", async () => {
    const limited = scriptedTx({ render, sql: [[/search_people_for_claim/, pgFailure("P0001", "limit", "claim_search_limit")]] });
    await expect(searchClaimCandidates(limited.tx, { query: "Omar Morkos", dob: null })).rejects.toBeInstanceOf(ClaimSearchLimitError);
    const broken = scriptedTx({ render, sql: [[/search_people_for_claim/, pgFailure("42883", "no function")]] });
    expect(await searchClaimCandidates(broken.tx, { query: "Omar Morkos", dob: null })).toEqual([]);
  });

  it("never sends a one-word or junk query", async () => {
    const t = scriptedTx({ render });
    expect(await searchClaimCandidates(t.tx, { query: "Omar", dob: null })).toEqual([]);
    expect(await searchClaimCandidates(t.tx, { query: "!!", dob: null })).toEqual([]);
    expect(t.executed).toEqual([]);
  });
});

describe("loadWelcomeData", () => {
  it("a waiting account with a pending request sees the person it picked, and no search runs", async () => {
    const t = scriptedTx({
      render,
      reads: {
        profiles: [[{ full_name: "Omar Morkos", display_name: null, date_of_birth: null, person_id: null, role: "viewer", approved_at: null, onboarded_at: null }]],
        link_requests: [[{ status: "pending", created_at: "2026-01-01T00:00:00+00:00" }]],
        relative_suggestions: [[{ id: "s1", name: "Mona", relation: "aunt", status: "pending", created_at: "2026-01-02T00:00:00+00:00" }]],
      },
      sql: [[/my_pending_claim_person/, [claimRow(P1)]]],
    });
    const w = await loadWelcomeData(t.tx, { id: ME });
    expect(w.pending?.person?.id).toBe(P1);
    expect(w.fullName).toBe("Omar Morkos");
    expect(w.suggestions).toEqual([{ id: "s1", name: "Mona", relation: "aunt", status: "pending", createdAt: "2026-01-02T00:00:00+00:00" }]);
    expect(t.executed.some((e) => /search_people_for_claim/.test(e.sql))).toBe(false);
  });

  it("failed reads give the old empty values instead of an error page", async () => {
    const t = scriptedTx({
      render,
      reads: { profiles: [pgFailure()], link_requests: [pgFailure()], relative_suggestions: [pgFailure()] },
    });
    const w = await loadWelcomeData(t.tx, { id: ME, user_metadata: { full_name: "a@b.test" } });
    expect(w).toMatchObject({ approved: false, linked: null, pending: null, suggestions: [], fullName: "" });
  });

  it("an account at the daily search limit still gets the page", async () => {
    const t = scriptedTx({
      render,
      reads: { profiles: [[{ full_name: "Omar Morkos", display_name: null, date_of_birth: null, person_id: null, role: "viewer", approved_at: null, onboarded_at: null }]] },
      sql: [[/search_people_for_claim/, pgFailure("P0001", "limit", "claim_search_limit")]],
    });
    expect((await loadWelcomeData(t.tx, { id: ME })).initialResults).toEqual([]);
  });
});

describe("loadMembersAdminData", () => {
  const profile = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    display_name: null,
    full_name: "Omar",
    email: "o@x.test",
    date_of_birth: null,
    created_at: "2026-01-01T00:00:00+00:00",
    role: "editor",
    person_id: null,
    approved_at: null,
    is_super_admin: false,
    is_super_editor: false,
    login_method: "email",
    pin_must_change: false,
    ...extra,
  });

  it("builds members, waiting accounts and requests; auth status is read as the viewer", async () => {
    const t = scriptedTx({
      render,
      reads: {
        profiles: [[profile(ME, { role: "admin" }), profile(P2)]],
        link_requests: [[{ id: "r1", profile_id: P2, person_id: null, parents_note: "hi", created_at: "2026-01-03T00:00:00+00:00" }]],
        people: [[]],
        relative_suggestions: [pgFailure()],
      },
    });
    m.authStatus.mockResolvedValue([{ id: P2, email: "o@x.test", email_confirmed_at: "2026-01-01T00:00:00+00:00" }]);
    const d = await loadMembersAdminData(t.tx, ME);
    expect(m.authStatus).toHaveBeenCalledWith(ME);
    expect(d.members.map((x) => x.id)).toEqual([ME, P2]);
    expect(d.pending.map((p) => p.id)).toEqual(["r1"]);
    expect(d.members[1].emailConfirmed).toBe(true);
    expect(d.suggestions).toEqual([]);
    expect(d.loadError).toBeUndefined();
    expect(t.reads).toEqual(["profiles", "link_requests", "people", "relative_suggestions"]);
  });

  it("reports a failed core read as loadError and survives a failed auth status", async () => {
    const t = scriptedTx({ render, reads: { profiles: [pgFailure("42501", "permission denied for table profiles")] } });
    m.authStatus.mockRejectedValue(new Error("nope"));
    const d = await loadMembersAdminData(t.tx, ME);
    expect(d.loadError).toBe("permission denied for table profiles");
    expect(d.members).toEqual([]);
  });
});

describe("member badge counts", () => {
  it("counts requests, unapproved accounts and suggestions; a failed suggestions read counts 0", async () => {
    const ok = scriptedTx({
      render,
      reads: {
        link_requests: [[{ profile_id: P1 }]],
        profiles: [[{ id: P1, role: "editor" }, { id: P2, role: "editor" }]],
        relative_suggestions: [[{ n: 3 }]],
      },
    });
    const withSuggestions = await countPendingMembers(ok.tx);
    const failing = scriptedTx({
      render,
      reads: {
        link_requests: [[{ profile_id: P1 }]],
        profiles: [[{ id: P1, role: "editor" }, { id: P2, role: "editor" }]],
        relative_suggestions: [pgFailure()],
      },
    });
    expect(withSuggestions - (await countPendingMembers(failing.tx))).toBe(3);
  });

  it("pending link requests: the count, or 0 on an error", async () => {
    expect(await countPendingLinkRequests(scriptedTx({ render, reads: { link_requests: [[{ n: 4 }]] } }).tx)).toBe(4);
    expect(await countPendingLinkRequests(scriptedTx({ render, reads: { link_requests: [pgFailure()] } }).tx)).toBe(0);
  });
});

describe("getViewer", () => {
  it("null when signed out, without reading", async () => {
    const t = scriptedTx({ render });
    expect(await getViewer(t.tx)).toBeNull();
    expect(t.reads).toEqual([]);
  });

  it("names the member from the profile, else their person, else a default", async () => {
    m.user = { id: ME, email: "x@y.test" };
    const base = { role: "editor", approved_at: "2026-01-01T00:00:00+00:00", is_super_admin: false, person_id: P1, display_name: null, full_name: null, first_name: null, last_name: null };
    const named = scriptedTx({ render, reads: { profiles: [[{ ...base, first_name: "Omar", last_name: "M" }]] } });
    expect(await getViewer(named.tx)).toEqual({ userId: ME, approved: true, isAdmin: false, personId: P1, name: "Omar M" });
    const fromPerson = scriptedTx({
      render,
      reads: { profiles: [[base]], people: [[{ given_en: "Mona", family_name_en: null, given_ar: null, family_name_ar: "مرقس" }]] },
    });
    expect((await getViewer(fromPerson.tx))?.name).toBe("Mona مرقس");
    const failing = scriptedTx({ render, reads: { profiles: [[base]], people: [pgFailure()] } });
    expect((await getViewer(failing.tx))?.name).toBe("A family member");
    expect(await getViewer(scriptedTx({ render, reads: { profiles: [pgFailure()] } }).tx)).toBeNull();
  });
});
