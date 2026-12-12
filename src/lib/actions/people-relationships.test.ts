// @vitest-environment node
// The family-editing actions (src/lib/actions/people.ts, src/lib/actions/relationships.ts)
// as the signed-in member: scope refusals (RLS skips or refuses), the guards
// that protect existing links, partial-success messages, and revalidation of
// BOTH people a relationship touches.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { fakeDb, pgError, type FakeDb, type FakeOptions, type Row } from "@/tests/stubs/fake-tables";
import { ADMIN_ONLY_DELETE, OUT_OF_SCOPE } from "@/lib/people/write-errors";

const h = vi.hoisted(() => ({ userId: null as string | null, db: null as unknown as FakeDb }));

vi.mock("drizzle-orm", async (orig) => ({ ...(await orig()), ...(await import("@/tests/stubs/fake-tables")).predicates }));
vi.mock("@/lib/db/member", async () => {
  const { fakeMember } = await import("@/tests/stubs/fake-tables");
  return { memberDb: async () => fakeMember(h.userId, h.db.tx) };
});
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  },
}));

const P = await import("./people");
const R = await import("./relationships");

const ME = "11111111-1111-4111-8111-111111111111";
const DAD = "a0000000-0000-4000-8000-000000000001";
const MUM = "a0000000-0000-4000-8000-000000000002";
const KID = "a0000000-0000-4000-8000-000000000003";
const SIB = "a0000000-0000-4000-8000-000000000004";
const OTHER_DAD = "a0000000-0000-4000-8000-000000000005";
const REL = "b0000000-0000-4000-8000-000000000001";

const person = (id: string, o: Row = {}): Row => ({
  id,
  slug: id.slice(-4),
  gender: "unknown",
  father_id: null,
  mother_id: null,
  deleted_at: null,
  notes_en: null,
  ...o,
});

/** Who RLS lets the member write: everyone except the ids listed. */
const outOfScope = (...ids: string[]): FakeOptions["canWrite"] => (t, row) => !ids.includes(row.id as string) && !ids.includes(t);

function seed(people: Row[], opts: FakeOptions = {}, relationships: Row[] = []) {
  h.db = fakeDb({ people, relationships }, { defaults: (t, n) => ({ id: `${t}-${n}`, deleted_at: null }), ...opts });
}
const row = (id: string) => h.db.tables.people.find((p) => p.id === id);
const form = (o: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, v);
  return fd;
};
const paths = () => revalidatePath.mock.calls.map((c) => c[0]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.userId = ME;
  seed([person(DAD, { gender: "m" }), person(MUM, { gender: "f" }), person(KID), person(SIB)]);
});

describe("createPerson", () => {
  test("a person needs a name (or to be a placeholder); nothing is written", async () => {
    expect(await P.createPerson(null, form({ gender: "m" }))).toMatchObject({ success: false, fieldErrors: { given_en: expect.any(String) } });
    expect(h.db.writes()).toEqual([]);
  });

  test("adds the person under the next free slug and opens their page", async () => {
    seed([person(DAD, { slug: "sam-haddad" })]);
    await expect(P.createPerson(null, form({ given_en: "Sam", family_name_en: "Haddad", gender: "m" }))).rejects.toMatchObject({
      to: "/person/sam-haddad-2",
    });
    expect(h.db.tables.people[1]).toMatchObject({ given_en: "Sam", slug: "sam-haddad-2", gender: "m", is_placeholder: false });
  });

  test("a partner link that fails still opens the new person's page (they are saved)", async () => {
    seed([person(MUM)], { canWrite: outOfScope("relationships") });
    await expect(P.createPerson(null, form({ given_en: "Sam", spouse_id: MUM }))).rejects.toMatchObject({ to: "/person/sam" });
    expect(h.db.tables.people).toHaveLength(2);
    expect(h.db.tables.relationships).toEqual([]);
  });

  test("an insert RLS refuses gives the close-family message", async () => {
    seed([], { canWrite: () => false });
    expect(await P.createPerson(null, form({ given_en: "Sam" }))).toEqual({ success: false, error: OUT_OF_SCOPE });
  });
});

describe("updatePerson", () => {
  test("changes only what was submitted and opens the person's page by slug", async () => {
    seed([person(KID, { slug: "kid", given_en: "Old", notes_en: "keep me" })]);
    await expect(P.updatePerson(KID, null, form({ given_en: "New", gender: "m" }))).rejects.toMatchObject({ to: "/person/kid" });
    expect(row(KID)).toMatchObject({ given_en: "New", gender: "m", notes_en: "keep me" });
  });

  test("someone outside the close family (RLS skips the row) is a refusal, not a redirect", async () => {
    seed([person(KID)], { canWrite: outOfScope(KID) });
    expect(await P.updatePerson(KID, null, form({ given_en: "New" }))).toEqual({ success: false, error: OUT_OF_SCOPE });
    expect(row(KID)?.given_en).toBeUndefined();
  });
});

describe("createPersonQuick", () => {
  test("won't add a second father: refused before the person is created", async () => {
    seed([person(KID, { father_id: DAD }), person(DAD)]);
    expect(await P.createPersonQuick(null, form({ given_en: "Bob", gender: "m", child_id: KID }))).toEqual({
      success: false,
      error: "This person already has a father. Unlink the existing one first.",
    });
    expect(h.db.writes()).toEqual([]);
  });

  test("a new mother fills the child's mother slot", async () => {
    const res = await P.createPersonQuick(null, form({ given_en: "Rana", gender: "f", child_id: KID }));
    expect(res).toMatchObject({ success: true, personId: expect.any(String) });
    expect(row(KID)?.mother_id).toBe(res?.personId);
    expect(paths()).toEqual(expect.arrayContaining(["/", `/person/${KID}`]));
  });

  test("partial success is said plainly: added, but not linked as a partner", async () => {
    seed([person(MUM)], { canWrite: outOfScope("relationships") });
    const res = await P.createPersonQuick(null, form({ given_en: "Sam", spouse_id: MUM }));
    expect(res).toEqual({ success: false, error: `Person added, but not linked as a partner: ${OUT_OF_SCOPE}` });
    expect(h.db.tables.people).toHaveLength(2);
  });

  test("partial success: added, but the child is outside the close family", async () => {
    seed([person(KID)], { canWrite: outOfScope(KID) });
    const res = await P.createPersonQuick(null, form({ given_en: "Sam", gender: "m", child_id: KID }));
    expect(res).toEqual({ success: false, error: `Person added, but not linked as a parent: ${OUT_OF_SCOPE}` });
    expect(row(KID)?.father_id).toBeNull();
  });
});

describe("linking parents", () => {
  test("nobody is their own parent", async () => {
    expect(await P.linkParentChild(KID, KID)).toMatchObject({ success: false });
    expect(await P.linkChild(KID, KID)).toMatchObject({ success: false });
    expect(h.db.log).toEqual([]);
  });

  test("a parent the member can't see is 'not found'", async () => {
    expect(await P.linkParentChild(OTHER_DAD, KID)).toEqual({ success: false, error: "Parent not found." });
    expect(await P.linkChild(OTHER_DAD, KID)).toEqual({ success: false, error: "Parent not found." });
  });

  test("an existing different parent is never overwritten", async () => {
    seed([person(DAD, { gender: "m" }), person(OTHER_DAD, { gender: "m" }), person(KID, { father_id: OTHER_DAD })]);
    expect(await P.linkParentChild(DAD, KID)).toEqual({ success: false, error: "This person already has a father. Unlink the existing one first." });
    expect(await P.linkChild(DAD, KID)).toEqual({ success: false, error: "This child already has a father. Unlink the existing one first." });
    expect(row(KID)?.father_id).toBe(OTHER_DAD);
  });

  test("links by gender, or by the slot the caller names, and refreshes both child paths", async () => {
    expect(await P.linkParentChild(MUM, KID)).toEqual({ success: true });
    expect(row(KID)?.mother_id).toBe(MUM);
    expect(paths()).toEqual(expect.arrayContaining(["/", `/person/${KID}`, `/person/${row(KID)?.slug}`]));
    expect(await P.linkChild(SIB, KID, "father_id")).toEqual({ success: true });
    expect(row(KID)?.father_id).toBe(SIB);
    expect(await P.linkChild(DAD, KID, "uncle_id" as "father_id")).toEqual({ success: false, error: "Invalid parent slot." });
  });

  test("a child outside the close family (RLS skips it) or deleted is a refusal", async () => {
    seed([person(DAD, { gender: "m" }), person(KID)], { canWrite: outOfScope(KID) });
    expect(await P.linkParentChild(DAD, KID)).toEqual({ success: false, error: OUT_OF_SCOPE });
    seed([person(DAD, { gender: "m" }), person(KID, { deleted_at: "2026-01-01T00:00:00+00:00" })]);
    expect(await P.linkChild(DAD, KID)).toEqual({ success: false, error: OUT_OF_SCOPE });
  });

  test("unlinkParent clears only the slot pointing at that parent", async () => {
    expect(await P.unlinkParent(DAD, "a0000000-0000-4000-8000-0000000000ff")).toEqual({ success: false, error: "Child not found." });
    seed([person(KID, { father_id: DAD, mother_id: MUM })]);
    expect(await P.unlinkParent(SIB, KID)).toEqual({ success: false, error: "Parent link not found." });
    expect(await P.unlinkParent(MUM, KID)).toEqual({ success: true });
    expect(row(KID)).toMatchObject({ father_id: DAD, mother_id: null });
    seed([person(KID, { father_id: DAD })], { canWrite: outOfScope(KID) });
    expect(await P.unlinkParent(DAD, KID)).toEqual({ success: false, error: OUT_OF_SCOPE });
  });
});

describe("updatePersonPhoto", () => {
  test("stores the bucket path; refuses anything else", async () => {
    expect(await P.updatePersonPhoto(KID, "javascript:alert(1)")).toEqual({ success: false, error: "Invalid photo" });
    expect(h.db.log).toEqual([]);
    expect(await P.updatePersonPhoto(KID, "people/kid.jpg")).toEqual({ success: true });
    expect(row(KID)?.photo_url).toBe("people/kid.jpg");
    expect(await P.updatePersonPhoto(KID, null)).toEqual({ success: true });
    expect(row(KID)?.photo_url).toBeNull();
  });

  test("outside the close family: refused", async () => {
    seed([person(KID)], { canWrite: outOfScope(KID) });
    expect(await P.updatePersonPhoto(KID, "people/kid.jpg")).toEqual({ success: false, error: OUT_OF_SCOPE });
  });
});

describe("linkSpouse", () => {
  test("nobody marries themselves", async () => {
    expect(await P.linkSpouse(DAD, DAD)).toMatchObject({ success: false });
  });

  test("creates the link and refreshes both partners", async () => {
    const res = await P.linkSpouse(DAD, MUM);
    expect(res).toEqual({ success: true, relationshipId: "relationships-1" });
    expect(h.db.tables.relationships).toEqual([expect.objectContaining({ person_a_id: DAD, person_b_id: MUM, type: "spouse", status: "current" })]);
    expect(paths()).toEqual(expect.arrayContaining([`/person/${DAD}`, `/person/${MUM}`]));
  });

  test("idempotent in either direction; only a different status is written", async () => {
    const rel = { id: REL, type: "spouse", person_a_id: MUM, person_b_id: DAD, status: "current" };
    seed([], {}, [{ ...rel }]);
    expect(await P.linkSpouse(DAD, MUM, "current")).toEqual({ success: true, relationshipId: REL });
    expect(h.db.writes()).toEqual([]);
    expect(await P.linkSpouse(DAD, MUM, "divorced")).toEqual({ success: true, relationshipId: REL });
    expect(h.db.tables.relationships).toEqual([expect.objectContaining({ id: REL, status: "divorced" })]);
  });

  test("a status change RLS skips is a refusal", async () => {
    seed([], { canWrite: outOfScope(REL) }, [{ id: REL, type: "spouse", person_a_id: DAD, person_b_id: MUM, status: "current" }]);
    expect(await P.linkSpouse(DAD, MUM, "widowed")).toEqual({ success: false, error: OUT_OF_SCOPE });
  });

  test("like PostgREST's maybeSingle(), two existing rows count as none", async () => {
    const dup = (id: string) => ({ id, type: "spouse", person_a_id: DAD, person_b_id: MUM, status: "current" });
    seed([], {}, [dup("r1"), dup("r2")]);
    await P.linkSpouse(DAD, MUM);
    expect(h.db.tables.relationships).toHaveLength(3);
  });
});

describe("addSibling", () => {
  test("already siblings: nothing to do", async () => {
    seed([person(KID, { father_id: DAD }), person(SIB, { father_id: DAD })]);
    expect(await P.addSibling(KID, SIB)).toEqual({ success: true });
    expect(h.db.writes()).toEqual([]);
  });

  test("different fathers are never merged", async () => {
    seed([person(KID, { father_id: DAD }), person(SIB, { father_id: OTHER_DAD })]);
    expect(await P.addSibling(KID, SIB)).toEqual({ success: false, error: "These two people have different fathers — unlink one first." });
  });

  test("someone the member can't see is 'not found'", async () => {
    expect(await P.addSibling(KID, OTHER_DAD)).toEqual({ success: false, error: "Person not found." });
  });

  test("shares the parent one of them already has", async () => {
    seed([person(KID, { mother_id: MUM }), person(SIB)]);
    expect(await P.addSibling(KID, SIB)).toEqual({ success: true });
    expect(row(SIB)?.mother_id).toBe(MUM);
    expect(paths()).toEqual(expect.arrayContaining([`/person/${KID}`, `/person/${SIB}`]));
  });

  test("neither has a parent: both are linked through an 'Unknown parent' placeholder", async () => {
    const res = await P.addSibling(KID, SIB);
    expect(res).toEqual({ success: true, placeholderId: expect.any(String) });
    const placeholder = row(res.placeholderId!);
    expect(placeholder).toMatchObject({ is_placeholder: true, gender: "unknown", slug: "unknown-parent" });
    expect(row(KID)?.father_id).toBe(res.placeholderId);
    expect(row(SIB)?.father_id).toBe(res.placeholderId);
  });

  test("if one of them is out of scope, the placeholder is undone and the other link cleared", async () => {
    seed([person(KID), person(SIB)], { canWrite: outOfScope(SIB) });
    const res = await P.addSibling(KID, SIB);
    expect(res).toEqual({ success: false, error: OUT_OF_SCOPE });
    expect(row(KID)?.father_id).toBeNull();
    const placeholder = h.db.tables.people.find((p) => p.is_placeholder);
    expect(placeholder?.deleted_at).toEqual(expect.any(String));
  });
});

describe("deleting a person", () => {
  test("delete_person runs as the member with the id", async () => {
    seed([], { call: () => [] });
    expect(await P.deletePersonCanvas(KID)).toEqual({ success: true });
    expect(h.db.writes()).toEqual([expect.objectContaining({ op: "call", table: "delete_person", args: [KID] })]);
    await expect(P.deletePerson(KID)).rejects.toMatchObject({ to: "/" });
  });

  test("its refusals keep their plain messages", async () => {
    seed([], { call: () => { throw pgError("42501", "Only an admin can delete this person", "admin_only_delete"); } });
    expect(await P.deletePersonCanvas(KID)).toEqual({ success: false, error: ADMIN_ONLY_DELETE });
    expect(await P.deletePerson(KID)).toEqual({ success: false, error: ADMIN_ONLY_DELETE });
    seed([], { call: () => { throw pgError("P0002", "That person is no longer in the tree"); } });
    expect(await P.deletePersonCanvas(KID)).toEqual({ success: false, error: "That person is no longer in the tree" });
  });
});

describe("relationships", () => {
  const rel = (o: Row = {}) => ({ id: REL, type: "godparent", person_a_id: DAD, person_b_id: KID, status: "current", ...o });

  test("createRelationship validates before any query", async () => {
    expect(await R.createRelationship(KID, null, form({ type: "spouse", status: "current" }))).toMatchObject({ error: "All fields are required." });
    expect(await R.createRelationship(KID, null, form({ other_person_id: "x", type: "spouse", status: "current" }))).toMatchObject({ error: "Invalid person ID." });
    expect(await R.createRelationship(KID, null, form({ other_person_id: DAD, type: "cousin", status: "current" }))).toMatchObject({ error: "Invalid relationship type." });
    expect(await R.createRelationship(KID, null, form({ other_person_id: DAD, type: "spouse", status: "engaged" }))).toMatchObject({ error: "Invalid relationship status." });
    expect(h.db.log).toEqual([]);
  });

  test("an existing link (either direction) is returned, not duplicated; both people refreshed", async () => {
    seed([], {}, [rel()]);
    const res = await R.createRelationship(KID, null, form({ other_person_id: DAD, type: "godparent", status: "current" }));
    expect(res).toEqual({ success: true, id: REL });
    expect(h.db.writes()).toEqual([]);
    expect(paths()).toEqual(expect.arrayContaining(["/", `/person/${KID}`, `/person/${DAD}`]));
  });

  test("a new link is added and both people refreshed", async () => {
    const res = await R.createRelationship(KID, null, form({ other_person_id: DAD, type: "raised_by", status: "current" }));
    expect(res).toEqual({ success: true, id: "relationships-1" });
    expect(h.db.tables.relationships).toEqual([expect.objectContaining({ person_a_id: KID, person_b_id: DAD, type: "raised_by" })]);
    expect(paths()).toEqual(expect.arrayContaining([`/person/${KID}`, `/person/${DAD}`]));
  });

  test("the database's symmetric scope guard: its own message, or the close-family one", async () => {
    seed([], { fail: (t, op) => (t === "relationships" && op === "insert" ? pgError("42501", "Rana is outside your close family.", "out_of_scope_link") : null) });
    expect(await R.createRelationship(KID, null, form({ other_person_id: DAD, type: "spouse", status: "current" }))).toEqual({
      success: false,
      error: "Rana is outside your close family.",
    });
    seed([], { canWrite: () => false });
    expect(await R.createRelationship(KID, null, form({ other_person_id: DAD, type: "spouse", status: "current" }))).toEqual({
      success: false,
      error: OUT_OF_SCOPE,
    });
  });

  test("deleteRelationship refreshes BOTH parties, read before the delete", async () => {
    seed([], {}, [rel()]);
    expect(await R.deleteRelationship(REL, SIB)).toEqual({ success: true });
    expect(h.db.tables.relationships).toEqual([]);
    expect(paths()).toEqual(expect.arrayContaining([`/person/${DAD}`, `/person/${KID}`]));
    expect(paths()).not.toContain(`/person/${SIB}`);
  });

  test("deleteRelationship: parties unreadable -> refreshes the page it came from", async () => {
    seed([], { fail: (t, op) => (t === "relationships" && op === "select" ? new Error("connection lost") : null) }, [rel()]);
    expect(await R.deleteRelationship(REL, SIB)).toEqual({ success: true });
    expect(paths()).toEqual(["/", `/person/${SIB}`]);
  });

  test("deleteRelationship / updateRelationshipStatus outside scope (RLS skips) are refusals and change nothing", async () => {
    seed([], { canWrite: () => false }, [rel()]);
    expect(await R.deleteRelationship(REL, KID)).toEqual({ success: false, error: OUT_OF_SCOPE });
    expect(await R.updateRelationshipStatus(REL, "divorced")).toEqual({ success: false, error: OUT_OF_SCOPE });
    expect(h.db.tables.relationships).toEqual([rel()]);
  });

  test("updateRelationshipStatus validates, writes and refreshes both parties", async () => {
    expect(await R.updateRelationshipStatus(REL, "engaged" as "current")).toEqual({ success: false, error: "Invalid status." });
    seed([], {}, [rel()]);
    expect(await R.updateRelationshipStatus(REL, "widowed")).toEqual({ success: true });
    expect(h.db.tables.relationships[0].status).toBe("widowed");
    expect(paths()).toEqual(expect.arrayContaining([`/person/${DAD}`, `/person/${KID}`]));
  });
});
