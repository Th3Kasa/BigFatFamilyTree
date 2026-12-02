import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const ME = "11111111-1111-4111-8111-111111111111";
const P1 = "22222222-2222-4222-8222-222222222222";

const m = vi.hoisted(() => ({ redirect: vi.fn((to: string) => Object.assign(new Error(`NEXT_REDIRECT ${to}`), { digest: "NEXT_REDIRECT" })) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw m.redirect(to);
  },
}));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => null }));
vi.mock("@/lib/db/client", () => ({ withUser: vi.fn() }));

import { handleFirstVisit } from "./onboarding";
import { loadProfileChecklist } from "./checklist-data";
import { fetchCurrentPerson } from "./current-person";

const dialect = new PgDialect();
const tableName = (t: Record<symbol, unknown>) => t[Symbol.for("drizzle:Name")] as string;

/**
 * A member transaction whose reads answer per table, in call order (an Error
 * entry is a database error), and which records raw SQL and savepoints.
 */
function memberTx(answers: Record<string, Array<unknown[] | Error>>) {
  const executed: string[] = [];
  const reads: string[] = [];
  const next = (name: string) => {
    reads.push(name);
    const a = answers[name]?.shift() ?? [];
    return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
  };
  const sp = {
    select: () => ({
      from: (t: Record<symbol, unknown>) => {
        const name = tableName(t);
        const q = { where: () => q, limit: () => next(name), then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => next(name).then(res, rej) };
        return q;
      },
    }),
    execute: async (q: SQL) => {
      executed.push(dialect.sqlToQuery(q).sql);
      return { rows: [] };
    },
  };
  const savepoint = vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(sp));
  return { tx: { transaction: savepoint } as never, executed, reads, savepoint };
}

const pgFailure = () => Object.assign(new Error("Failed query"), { cause: { code: "42P01", message: "relation does not exist" } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("handleFirstVisit", () => {
  const approvedLinked = { role: "editor", approved_at: "2026-01-01T00:00:00+00:00", person_id: P1, onboarded_at: null };

  it("sends a new member to the tour, after the database work (redirect is not swallowed)", async () => {
    const t = memberTx({ profiles: [[approvedLinked]] });
    await expect(handleFirstVisit(t.tx, ME, {})).rejects.toThrow("NEXT_REDIRECT /?tour=1");
    expect(t.executed).toEqual([]);
  });

  it("on the tour, stamps onboarded_at through mark_onboarded() and stays", async () => {
    const t = memberTx({ profiles: [[approvedLinked]] });
    await handleFirstVisit(t.tx, ME, { tour: "1" });
    expect(t.executed).toEqual(["select public.mark_onboarded()"]);
    expect(m.redirect).not.toHaveBeenCalled();
  });

  it("does nothing for onboarded, unapproved or missing profiles, and never throws on a database error", async () => {
    await handleFirstVisit(memberTx({ profiles: [[{ ...approvedLinked, onboarded_at: "2026-01-02T00:00:00+00:00" }]] }).tx, ME, {});
    await handleFirstVisit(memberTx({ profiles: [[{ ...approvedLinked, role: "viewer", approved_at: null }]] }).tx, ME, {});
    await handleFirstVisit(memberTx({ profiles: [[]] }).tx, ME, {});
    const failing = memberTx({ profiles: [pgFailure()] });
    await expect(handleFirstVisit(failing.tx, ME, {})).resolves.toBeUndefined();
    expect(failing.savepoint).toHaveBeenCalledTimes(1);
    expect(m.redirect).not.toHaveBeenCalled();
  });
});

describe("loadProfileChecklist", () => {
  const profile = { role: "editor", approved_at: "2026-01-01T00:00:00+00:00", person_id: P1, checklist_dismissed_at: null };
  const person = { id: P1, slug: "omar", photo_url: null, birth_date: "1990", father_id: null, mother_id: null };

  it("builds the checklist from the person and the two counts", async () => {
    const t = memberTx({ profiles: [[profile]], people: [[person]], events: [[{ n: 2 }]], relative_suggestions: [[{ n: 0 }]] });
    const c = await loadProfileChecklist(t.tx, ME);
    expect(c).not.toBeNull();
    expect(t.reads).toEqual(["profiles", "people", "events", "relative_suggestions"]);
    expect(t.savepoint).toHaveBeenCalledTimes(4);
  });

  it("a failed count reads as 0 instead of hiding the checklist", async () => {
    const ok = await loadProfileChecklist(
      memberTx({ profiles: [[profile]], people: [[person]], events: [[{ n: 1 }]], relative_suggestions: [[{ n: 1 }]] }).tx,
      ME,
    );
    const failed = await loadProfileChecklist(
      memberTx({ profiles: [[profile]], people: [[person]], events: [pgFailure()], relative_suggestions: [pgFailure()] }).tx,
      ME,
    );
    expect(failed).not.toBeNull();
    expect(failed).not.toEqual(ok);
  });

  it("is null when not approved, not linked, dismissed, the person is gone, or the profile read fails", async () => {
    expect(await loadProfileChecklist(memberTx({ profiles: [[{ ...profile, role: "viewer", approved_at: null }]] }).tx, ME)).toBeNull();
    expect(await loadProfileChecklist(memberTx({ profiles: [[{ ...profile, person_id: null }]] }).tx, ME)).toBeNull();
    expect(await loadProfileChecklist(memberTx({ profiles: [[{ ...profile, checklist_dismissed_at: "2026-01-03T00:00:00+00:00" }]] }).tx, ME)).toBeNull();
    expect(await loadProfileChecklist(memberTx({ profiles: [[profile]], people: [[]] }).tx, ME)).toBeNull();
    expect(await loadProfileChecklist(memberTx({ profiles: [pgFailure()] }).tx, ME)).toBeNull();
  });
});

describe("fetchCurrentPerson", () => {
  it("the linked person, with the photo turned into a link", async () => {
    const t = memberTx({
      profiles: [[{ person_id: P1 }]],
      people: [[{ id: P1, slug: "omar", given_en: "Omar", given_ar: null, family_name_en: null, family_name_ar: null, photo_url: "abc/x.jpg" }]],
    });
    const p = await fetchCurrentPerson(t.tx, ME);
    expect(p?.id).toBe(P1);
    expect(p?.photo_url).toMatch(/^\/api\/photo\?/);
  });

  it("null when not linked, the person is gone, or on a database error", async () => {
    expect(await fetchCurrentPerson(memberTx({ profiles: [[{ person_id: null }]] }).tx, ME)).toBeNull();
    expect(await fetchCurrentPerson(memberTx({ profiles: [[{ person_id: P1 }]], people: [[]] }).tx, ME)).toBeNull();
    expect(await fetchCurrentPerson(memberTx({ profiles: [pgFailure()] }).tx, ME)).toBeNull();
  });
});
