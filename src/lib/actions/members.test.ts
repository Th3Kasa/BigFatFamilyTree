// @vitest-environment node
// src/lib/actions/members.ts on Drizzle: every statement runs as the verified caller
// (memberDbFor(ctx.userId)), the guards and "nothing changed" checks are the
// same, and Postgres errors (23503, 23505, RAISE hints) map to the same messages.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { fakeDb, pgError, type FakeDb, type FakeOptions, type Row } from "@/tests/stubs/fake-tables";

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  admin: null as { userId: string; isSuperAdmin: boolean } | null,
  signedIn: null as string | null,
  asUser: [] as string[],
  afterTasks: [] as Array<() => unknown>,
}));

vi.mock("drizzle-orm", async (orig) => ({ ...(await orig()), ...(await import("@/tests/stubs/fake-tables")).predicates }));
vi.mock("@/lib/db/member", async () => {
  const { fakeMember } = await import("@/tests/stubs/fake-tables");
  return {
    memberDbFor: (userId: string) => {
      h.asUser.push(userId);
      return fakeMember(userId, h.db.tx);
    },
  };
});
vi.mock("@/lib/db/client", () => ({
  withUser: async (userId: string, fn: (tx: unknown) => unknown) => {
    h.asUser.push(userId);
    return fn(h.db.tx);
  },
}));
vi.mock("@/lib/members/auth", () => ({
  getAdminContext: async () => h.admin,
  getSuperAdminContext: async () => (h.admin?.isSuperAdmin ? h.admin : null),
  getSignedInUserId: async () => (h.signedIn ? { userId: h.signedIn } : null),
}));
vi.mock("@/lib/lang/server", () => ({ getLang: async () => "en" }));
const checkLimit = vi.fn(async (..._a: unknown[]) => ({ success: true }));
vi.mock("@/lib/ratelimit", () => ({ checkLimit: (...a: unknown[]) => checkLimit(...a) }));
const inviteAccount = vi.fn();
const deleteAccount = vi.fn();
vi.mock("@/lib/members/account-admin", () => ({
  canBecomeAdmin: async () => true,
  deleteAccount: (...a: unknown[]) => deleteAccount(...a),
  inviteAccount: (...a: unknown[]) => inviteAccount(...a),
  inviteRedirectUrl: () => "http://localhost/invite",
  NEEDS_EMAIL_FOR_ADMIN: { en: "Needs an email first.", ar: "" },
}));
const notifyMemberApproved = vi.fn();
const notifyAdminsOfRequest = vi.fn();
const notifyAdminsOfSuggestion = vi.fn();
vi.mock("@/lib/notify/email", () => ({
  notifyMemberApproved: (...a: unknown[]) => notifyMemberApproved(...a),
  notifyAdminsOfRequest: (...a: unknown[]) => notifyAdminsOfRequest(...a),
  notifyAdminsOfSuggestion: (...a: unknown[]) => notifyAdminsOfSuggestion(...a),
}));
const searchClaimCandidates = vi.fn();
vi.mock("@/lib/members/search", () => ({ searchClaimCandidates: (...a: unknown[]) => searchClaimCandidates(...a) }));
const createPersonQuick = vi.fn();
vi.mock("@/lib/actions/people", () => ({ createPersonQuick: (...a: unknown[]) => createPersonQuick(...a) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void h.afterTasks.push(fn) }));

const actions = await import("./members");
const { ClaimSearchLimitError } = await import("@/lib/members/claim-query");

const OWNER = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const PERSON = "55555555-5555-4555-8555-555555555555";
const PERSON2 = "66666666-6666-4666-8666-666666666666";
const REQUEST = "77777777-7777-4777-8777-777777777777";
const SUGGESTION = "88888888-8888-4888-8888-888888888888";

function seed(tables: Record<string, Row[]> = {}, opts: FakeOptions = {}) {
  h.db = fakeDb(
    {
      profiles: [
        { id: OWNER, role: "admin", is_super_admin: true, is_super_editor: false, approved_at: "2026-01-01T00:00:00+00:00", person_id: null, full_name: "Owner" },
        { id: ADMIN, role: "admin", is_super_admin: false, is_super_editor: false, approved_at: "2026-01-01T00:00:00+00:00", person_id: null, full_name: "Admin" },
        { id: MEMBER, role: "viewer", is_super_admin: false, is_super_editor: false, approved_at: null, person_id: null, full_name: "Sara Haddad", email: "sara@example.test", date_of_birth: "1990-04-02" },
        { id: OTHER, role: "editor", is_super_admin: false, is_super_editor: false, approved_at: "2026-01-01T00:00:00+00:00", person_id: PERSON2, full_name: "Omar" },
      ],
      people: [
        { id: PERSON, deleted_at: null, gender: "f" },
        { id: PERSON2, deleted_at: null, gender: "m" },
      ],
      link_requests: [{ id: REQUEST, profile_id: MEMBER, person_id: PERSON, parents_note: null, status: "pending" }],
      relative_suggestions: [{ id: SUGGESTION, suggested_by: MEMBER, status: "pending", person_id: null }],
      ...tables,
    },
    opts,
  );
}
const row = (table: string, id: string) => h.db.tables[table]!.find((r) => r.id === id)!;

beforeEach(() => {
  vi.clearAllMocks();
  checkLimit.mockResolvedValue({ success: true });
  h.admin = { userId: ADMIN, isSuperAdmin: false };
  h.signedIn = MEMBER;
  h.asUser = [];
  h.afterTasks = [];
  seed();
});

describe("admin gate", () => {
  test("non-admins are refused before any query", async () => {
    h.admin = null;
    for (const r of [
      await actions.linkMemberToPerson({ profileId: MEMBER, personId: PERSON }),
      await actions.approveLinkRequest({ requestId: REQUEST }),
      await actions.declineLinkRequest({ requestId: REQUEST }),
      await actions.changeMemberRole({ profileId: MEMBER, role: "editor" }),
      await actions.letInMember({ profileId: MEMBER }),
      await actions.removeMemberAccess({ profileId: MEMBER }),
      await actions.unlinkMember({ profileId: OTHER }),
      await actions.resolveSuggestion({ suggestionId: SUGGESTION, outcome: "dismissed" }),
    ]) {
      expect(r).toEqual({ ok: false, error: "Only admins can do that." });
    }
    expect(h.db.log).toEqual([]);
  });

  test("owner-only actions refuse a normal admin", async () => {
    expect(await actions.deleteMember({ profileId: MEMBER, confirmName: "Sara Haddad" })).toEqual({
      ok: false,
      error: "Only the owner can do that.",
    });
    expect(deleteAccount).not.toHaveBeenCalled();
  });
});

describe("linking an account to a person", () => {
  test("links, lets them in, closes their pending request and tells them, all as the admin", async () => {
    const r = await actions.linkMemberToPerson({ profileId: MEMBER, personId: PERSON });
    expect(r).toEqual({ ok: true, message: "Link saved." });
    expect(row("profiles", MEMBER)).toMatchObject({ person_id: PERSON });
    expect(row("profiles", MEMBER).approved_at).toEqual(expect.any(String));
    expect(row("link_requests", REQUEST)).toMatchObject({ status: "approved", person_id: PERSON, reviewed_by: ADMIN });
    expect(new Set(h.asUser)).toEqual(new Set([ADMIN]));
    await Promise.all(h.afterTasks.map((f) => f()));
    expect(notifyMemberApproved).toHaveBeenCalledWith(MEMBER, "en");
  });

  test("an already approved account keeps its approval and gets no email", async () => {
    seed();
    row("profiles", MEMBER).approved_at = "2026-02-02T00:00:00+00:00";
    await actions.linkMemberToPerson({ profileId: MEMBER, personId: PERSON });
    expect(row("profiles", MEMBER).approved_at).toBe("2026-02-02T00:00:00+00:00");
    expect(h.afterTasks).toEqual([]);
  });

  test("a removed person is refused", async () => {
    row("people", PERSON).deleted_at = "2026-03-01T00:00:00+00:00";
    expect(await actions.linkMemberToPerson({ profileId: MEMBER, personId: PERSON })).toEqual({
      ok: false,
      error: "That person is no longer in the tree.",
    });
    expect(h.db.writes()).toEqual([]);
  });

  test("a person another account already has is refused, naming that account", async () => {
    expect(await actions.linkMemberToPerson({ profileId: MEMBER, personId: PERSON2 })).toEqual({
      ok: false,
      error: "That person is already linked to Omar. Unlink them first.",
    });
    expect(h.db.writes()).toEqual([]);
  });

  test("relinking the same account to its own person is not a conflict", async () => {
    expect(await actions.linkMemberToPerson({ profileId: OTHER, personId: PERSON2 })).toMatchObject({ ok: true });
  });

  test("a unique violation (raced link) maps to the friendly message", async () => {
    seed({}, { fail: (t, op) => (t === "profiles" && op === "update" ? pgError("23505", "duplicate key") : null) });
    expect(await actions.linkMemberToPerson({ profileId: MEMBER, personId: PERSON })).toEqual({
      ok: false,
      error: "That person is already linked to another account.",
    });
    expect(row("link_requests", REQUEST).status).toBe("pending");
  });

  test("an update that touches no row (gone, or RLS) reports the member missing", async () => {
    seed({}, { canWrite: (t, _r, op) => !(t === "profiles" && op === "update") });
    expect(await actions.linkMemberToPerson({ profileId: MEMBER, personId: PERSON })).toEqual({
      ok: false,
      error: "That member no longer exists.",
    });
  });

  test("approve uses the person the request claimed; a handled request is refused", async () => {
    expect(await actions.approveLinkRequest({ requestId: REQUEST })).toEqual({ ok: true, message: "Linked." });
    expect(row("profiles", MEMBER).person_id).toBe(PERSON);
    expect(await actions.approveLinkRequest({ requestId: REQUEST })).toEqual({
      ok: false,
      error: "Someone already handled this request.",
    });
  });

  test("a 'not in the tree' request can't be approved directly", async () => {
    row("link_requests", REQUEST).person_id = null;
    expect(await actions.approveLinkRequest({ requestId: REQUEST })).toMatchObject({ ok: false, error: expect.stringContaining("Add to tree & link") });
  });

  test("linkRequestToPerson links the requester to the admin's pick", async () => {
    seed({ people: [{ id: PERSON, deleted_at: null }, { id: PERSON2, deleted_at: null }] });
    row("profiles", OTHER).person_id = null;
    expect(await actions.linkRequestToPerson({ requestId: REQUEST, personId: PERSON2 })).toEqual({ ok: true, message: "Linked." });
    expect(row("profiles", MEMBER).person_id).toBe(PERSON2);
    expect(row("link_requests", REQUEST)).toMatchObject({ status: "approved", person_id: PERSON2 });
  });

  test("addToTreeAndLink creates the person from the profile, then links", async () => {
    row("link_requests", REQUEST).person_id = null;
    createPersonQuick.mockImplementation(async () => {
      h.db.tables.people!.push({ id: PERSON2 + "x", deleted_at: null });
      return { success: true, personId: PERSON2 + "x" };
    });
    const r = await actions.addToTreeAndLink({ requestId: REQUEST });
    expect(r).toEqual({ ok: true, message: "Added to the tree and linked." });
    const form = createPersonQuick.mock.calls[0]![1] as FormData;
    expect(form.get("given_en")).toBe("Sara");
    expect(form.get("family_name_en")).toBe("Haddad");
    expect(form.get("birth_date")).toBeTruthy();
    expect(row("profiles", MEMBER).person_id).toBe(PERSON2 + "x");
  });

  test("addToTreeAndLink refuses an account that is already linked", async () => {
    row("link_requests", REQUEST).person_id = null;
    row("profiles", MEMBER).person_id = PERSON;
    expect(await actions.addToTreeAndLink({ requestId: REQUEST })).toEqual({ ok: false, error: "That member is already linked." });
    expect(createPersonQuick).not.toHaveBeenCalled();
  });

  test("decline only closes a request that is still pending", async () => {
    expect(await actions.declineLinkRequest({ requestId: REQUEST })).toEqual({ ok: true, message: "Request declined." });
    expect(row("link_requests", REQUEST)).toMatchObject({ status: "declined", reviewed_by: ADMIN });
    expect(await actions.declineLinkRequest({ requestId: REQUEST })).toEqual({
      ok: false,
      error: "Someone already handled this request.",
    });
  });

  test("unlink clears person_id; nothing updated is a failure", async () => {
    expect(await actions.unlinkMember({ profileId: OTHER })).toEqual({ ok: true, message: "Unlinked." });
    expect(row("profiles", OTHER).person_id).toBeNull();
    seed({}, { fail: (t, op) => (t === "profiles" && op === "update" ? new Error("connection reset") : null) });
    expect(await actions.unlinkMember({ profileId: OTHER })).toEqual({ ok: false, error: "Couldn't unlink. Please try again." });
  });
});

describe("member requests", () => {
  test("submitLinkRequest inserts a pending request for the caller and tells the admins", async () => {
    expect(await actions.submitLinkRequest({ personId: PERSON })).toEqual({ ok: true });
    const inserted = h.db.writes("link_requests")[0]!.rows[0];
    expect(inserted).toMatchObject({ profile_id: MEMBER, person_id: PERSON, parents_note: null, status: "pending" });
    expect(new Set(h.asUser)).toEqual(new Set([MEMBER]));
    await Promise.all(h.afterTasks.map((f) => f()));
    expect(notifyAdminsOfRequest).toHaveBeenCalledWith({ profileId: MEMBER, personId: PERSON });
  });

  test("'not in the tree' travels as one note", async () => {
    await actions.submitLinkRequest({ personId: null, fatherName: "Khalil", motherName: "Mona" });
    const note = h.db.writes("link_requests")[0]!.rows[0]!.parents_note as string;
    expect(note).toContain("Khalil");
    expect(note).toContain("Mona");
  });

  test("an account that is already linked can't ask again", async () => {
    row("profiles", MEMBER).person_id = PERSON;
    expect(await actions.submitLinkRequest({ personId: PERSON })).toEqual({
      ok: false,
      error: "You're already linked to the family tree.",
    });
    expect(h.db.writes()).toEqual([]);
  });

  test("a person someone already claimed is refused before the insert", async () => {
    seed({}, { call: (fn) => (fn === "claimed_person_ids" ? [{ id: PERSON }] : []) });
    expect(await actions.submitLinkRequest({ personId: PERSON })).toMatchObject({ ok: false, error: expect.stringContaining("already claimed") });
    expect(h.db.writes("link_requests")).toEqual([]);
  });

  test("foreign-key and unique violations map to their messages", async () => {
    seed({}, { fail: (t, op) => (t === "link_requests" && op === "insert" ? pgError("23503", "fk") : null) });
    expect(await actions.submitLinkRequest({ personId: PERSON })).toEqual({ ok: false, error: "That person is no longer in the tree." });
    seed({}, { fail: (t, op) => (t === "link_requests" && op === "insert" ? pgError("23505", "dup") : null) });
    expect(await actions.submitLinkRequest({ personId: PERSON })).toEqual({
      ok: false,
      error: "You already have a request waiting for an admin.",
    });
    seed({}, { fail: (t, op) => (t === "link_requests" && op === "insert" ? new Error("socket closed") : null) });
    expect(await actions.submitLinkRequest({ personId: PERSON })).toEqual({
      ok: false,
      error: "Couldn't send your request. Please try again.",
    });
    expect(notifyAdminsOfRequest).not.toHaveBeenCalled();
  });

  test("signed out or rate limited: refused", async () => {
    h.signedIn = null;
    expect(await actions.submitLinkRequest({ personId: PERSON })).toEqual({ ok: false, error: "Please sign in again." });
    h.signedIn = MEMBER;
    checkLimit.mockResolvedValueOnce({ success: false });
    expect(await actions.submitLinkRequest({ personId: PERSON })).toEqual({ ok: false, error: "Slow down a moment and try again." });
    expect(h.db.log).toEqual([]);
  });

  test("cancel withdraws only the caller's pending request", async () => {
    expect(await actions.cancelMyLinkRequest()).toEqual({ ok: true });
    expect(row("link_requests", REQUEST).status).toBe("cancelled");
    expect(await actions.cancelMyLinkRequest()).toMatchObject({ ok: false, error: expect.stringContaining("already handled") });
  });

  test("claim search: DOB comes from the profile; the daily limit and failures are handled", async () => {
    searchClaimCandidates.mockResolvedValueOnce([{ id: PERSON }]);
    expect(await actions.searchClaimCandidatesAction({ query: "Sara Haddad" })).toEqual({ ok: true, data: [{ id: PERSON }] });
    expect(searchClaimCandidates.mock.calls[0]![1]).toEqual({ query: "Sara Haddad", dob: "1990-04-02" });

    searchClaimCandidates.mockRejectedValueOnce(new ClaimSearchLimitError());
    expect(await actions.searchClaimCandidatesAction({ query: "Sara Haddad" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("today's searches"),
    });

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    searchClaimCandidates.mockRejectedValueOnce(new Error("connection reset"));
    expect(await actions.searchClaimCandidatesAction({ query: "Sara Haddad" })).toEqual({ ok: true, data: [] });
    log.mockRestore();
    expect(new Set(h.asUser)).toEqual(new Set([MEMBER]));
  });
});

describe("roles and access", () => {
  test("a normal admin changes viewer -> super editor", async () => {
    expect(await actions.changeMemberRole({ profileId: MEMBER, role: "super_editor" })).toEqual({
      ok: true,
      message: "Permissions updated.",
    });
    expect(row("profiles", MEMBER)).toMatchObject({ role: "editor", is_super_editor: true });
  });

  test("making an admin is the owner's call; the same role is refused", async () => {
    expect(await actions.changeMemberRole({ profileId: MEMBER, role: "admin" })).toEqual({
      ok: false,
      error: "Only the owner can make or remove admins.",
    });
    expect(await actions.changeMemberRole({ profileId: MEMBER, role: "viewer" })).toEqual({
      ok: false,
      error: "That's already their permission.",
    });
    expect(await actions.changeMemberRole({ profileId: OWNER, role: "viewer" })).toEqual({
      ok: false,
      error: "The owner's account can't be changed.",
    });
    expect(h.db.writes()).toEqual([]);
  });

  test("the database guards' hints map to their messages", async () => {
    h.admin = { userId: OWNER, isSuperAdmin: true };
    seed({}, { fail: (t, op) => (t === "profiles" && op === "update" ? pgError("P0001", "cannot remove the last admin", "last_admin") : null) });
    expect(await actions.changeMemberRole({ profileId: ADMIN, role: "viewer" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("at least one admin"),
    });
    seed({}, { fail: (t, op) => (t === "profiles" && op === "update" ? pgError("P0001", "nope", "super_admin_required") : null) });
    expect(await actions.changeMemberRole({ profileId: ADMIN, role: "viewer" })).toEqual({
      ok: false,
      error: "Only the owner can make or remove admins.",
    });
  });

  test("let in: only a waiting account, then they're told", async () => {
    expect(await actions.letInMember({ profileId: MEMBER })).toEqual({ ok: true, message: "They're in." });
    expect(row("profiles", MEMBER).approved_at).toEqual(expect.any(String));
    expect(h.afterTasks).toHaveLength(1);
    expect(await actions.letInMember({ profileId: MEMBER })).toEqual({
      ok: false,
      error: "That member was already let in.",
    });
  });

  test("remove access: refused for admins; clears approval and link otherwise", async () => {
    expect(await actions.removeMemberAccess({ profileId: ADMIN })).toMatchObject({ ok: false, error: expect.stringContaining("Admins always have access") });
    expect(await actions.removeMemberAccess({ profileId: OTHER })).toEqual({ ok: true, message: "Access removed." });
    expect(row("profiles", OTHER)).toMatchObject({ approved_at: null, person_id: null });
  });

  test("owner deletes an account only with the right name, never their own", async () => {
    h.admin = { userId: OWNER, isSuperAdmin: true };
    deleteAccount.mockResolvedValue({ ok: true });
    expect(await actions.deleteMember({ profileId: MEMBER, confirmName: "someone else" })).toEqual({
      ok: false,
      error: "The name you typed doesn't match.",
    });
    expect(await actions.deleteMember({ profileId: OWNER, confirmName: "Owner" })).toEqual({
      ok: false,
      error: "You can't delete your own account here.",
    });
    expect(await actions.deleteMember({ profileId: MEMBER, confirmName: "sara  haddad" })).toEqual({ ok: true, message: "Account deleted." });
    expect(deleteAccount).toHaveBeenCalledWith({
      adminId: OWNER,
      profileId: MEMBER,
      snapshot: { full_name: "Sara Haddad", role: "viewer", person_id: null },
    });
  });

  test("invite refuses a person who already has an account", async () => {
    h.admin = { userId: OWNER, isSuperAdmin: true };
    expect(await actions.inviteMember({ fullName: "New One", email: "new@example.test", role: "viewer", personId: PERSON2 })).toEqual({
      ok: false,
      error: "That person is already linked to an account.",
    });
    expect(inviteAccount).not.toHaveBeenCalled();
  });
});

describe("suggested relatives and the checklist", () => {
  test("suggest: inserted as the caller; the daily limit hint maps to its message", async () => {
    expect(await actions.suggestRelative({ name: "Aunt Huda", relation: "aunt" })).toMatchObject({ ok: true });
    expect(h.db.writes("relative_suggestions")[0]!.rows[0]).toMatchObject({
      suggested_by: MEMBER,
      name: "Aunt Huda",
      relation: "aunt",
      status: "pending",
    });
    seed({}, { fail: (t) => (t === "relative_suggestions" ? pgError("P0001", "limit", "suggestion_limit") : null) });
    expect(await actions.suggestRelative({ name: "Aunt Huda", relation: "aunt" })).toEqual({
      ok: false,
      error: "That's plenty for today. Please try again tomorrow.",
    });
  });

  test("resolve: only a pending suggestion", async () => {
    expect(await actions.resolveSuggestion({ suggestionId: SUGGESTION, outcome: "dismissed" })).toEqual({ ok: true, message: "Dismissed." });
    expect(row("relative_suggestions", SUGGESTION).status).toBe("dismissed");
    expect(await actions.resolveSuggestion({ suggestionId: SUGGESTION, outcome: "already_in_tree" })).toEqual({
      ok: false,
      error: "Someone already handled this suggestion.",
    });
  });

  test("dismiss checklist calls the SQL function as the caller", async () => {
    expect(await actions.dismissProfileChecklist()).toEqual({ ok: true });
    expect(h.db.writes()).toEqual([{ op: "call", table: "dismiss_checklist", rows: [], args: [] }]);
    seed({}, { call: () => { throw pgError("42501", "denied"); } });
    expect(await actions.dismissProfileChecklist()).toEqual({ ok: false, error: "Couldn't hide that. Please try again." });
  });

  test("addFamilyMember checks the parents' genders, then marks the suggestion added", async () => {
    const fd = (o: Record<string, string>) => {
      const f = new FormData();
      for (const [k, v] of Object.entries(o)) f.set(k, v);
      return f;
    };
    expect(await actions.addFamilyMember(null, fd({ given_en: "Lina", gender: "f", mother_id: PERSON2 }))).toMatchObject({
      ok: false,
      fieldErrors: { mother_id: "A mother can't be marked male." },
    });
    expect(await actions.addFamilyMember(null, fd({ given_en: "Lina", gender: "f", father_id: PERSON, mother_id: "" }))).toMatchObject({
      ok: false,
      fieldErrors: { father_id: "A father can't be marked female." },
    });
    expect(createPersonQuick).not.toHaveBeenCalled();

    createPersonQuick.mockResolvedValue({ success: true, personId: "99999999-9999-4999-8999-999999999999" });
    const r = await actions.addFamilyMember(null, fd({ given_en: "Lina", gender: "f", mother_id: PERSON, suggestion_id: SUGGESTION }));
    expect(r).toMatchObject({ ok: true, personId: "99999999-9999-4999-8999-999999999999" });
    expect(row("relative_suggestions", SUGGESTION)).toMatchObject({ status: "added", person_id: "99999999-9999-4999-8999-999999999999" });
    expect(new Set(h.asUser)).toEqual(new Set([ADMIN]));
  });
});
