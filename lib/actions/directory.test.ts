import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "11111111-1111-4111-8111-111111111111";

const m = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  asUser: [] as string[],
  people: [] as Record<string, unknown>[],
  stories: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => m.user }));
vi.mock("@/lib/db/client", () => ({
  withUser: async (userId: string, fn: (tx: unknown) => Promise<unknown>) => {
    m.asUser.push(userId);
    let call = 0;
    const tx = {
      select: () => {
        const rows = call++ === 0 ? m.people : m.stories;
        const q = { from: () => q, where: () => q, orderBy: () => Object.assign(Promise.resolve(rows), { limit: async () => rows }) };
        return q;
      },
    };
    return fn(tx);
  },
}));

import { loadFamilyDirectory } from "./directory";

beforeEach(() => {
  m.user = { id: ME, email: "a@b.test" };
  m.asUser = [];
  m.people = [];
  m.stories = [];
});

describe("loadFamilyDirectory", () => {
  it("is empty when signed out, without touching the database", async () => {
    m.user = null;
    expect(await loadFamilyDirectory()).toEqual({ people: [], stories: [] });
    expect(m.asUser).toEqual([]);
  });

  it("reads as the signed-in member, drops placeholders and links photos through /api/photo", async () => {
    const base = { slug: null, given_ar: null, family_name_en: null, family_name_ar: null, gender: "m", birth_date: null, death_date: null };
    m.people = [
      { ...base, id: "p1", given_en: "Ann", photo_url: "abc/x.jpg", is_placeholder: false },
      { ...base, id: "p2", given_en: "Unknown", photo_url: null, is_placeholder: true },
      { ...base, id: "p3", given_en: "Bob", photo_url: null, is_placeholder: false },
    ];
    m.stories = [{ id: "s1", person_id: "p1", type: "birth", location: "Cairo", story_en: null, story_ar: null }];
    const dir = await loadFamilyDirectory();
    expect(m.asUser).toEqual([ME]);
    expect(dir.people.map((p) => p.id)).toEqual(["p1", "p3"]);
    expect(dir.people[0].photo_url).toBe("/api/photo?p=abc%2Fx.jpg&w=384");
    expect(dir.people[0]).not.toHaveProperty("is_placeholder");
    expect(dir.stories).toEqual(m.stories);
  });
});
