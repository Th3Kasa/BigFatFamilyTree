// @vitest-environment node
// updateUserRole (src/lib/actions/admin.ts) and the tree-layout actions
// (src/lib/actions/canvas.ts): who may do what, as the signed-in member.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { fakeDb, pgError, type FakeDb, type FakeOptions, type Row } from "@/tests/stubs/fake-tables";

const h = vi.hoisted(() => ({ userId: null as string | null, db: null as unknown as FakeDb }));

vi.mock("drizzle-orm", async (orig) => ({ ...(await orig()), ...(await import("@/tests/stubs/fake-tables")).predicates }));
vi.mock("@/lib/db/member", async () => {
  const { fakeMember } = await import("@/tests/stubs/fake-tables");
  return { memberDb: async () => fakeMember(h.userId, h.db.tx) };
});
const canBecomeAdmin = vi.fn(async (_id: string) => true);
vi.mock("@/lib/members/account-admin", () => ({
  canBecomeAdmin: (id: string) => canBecomeAdmin(id),
  NEEDS_EMAIL_FOR_ADMIN: { en: "Needs an email first.", ar: "" },
}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  },
}));

const { updateUserRole } = await import("./admin");
const { autoLayoutAll, saveCardOffset, saveChildrenOrder } = await import("./canvas");

const ADMIN = "11111111-1111-4111-8111-111111111111";
const EDITOR = "22222222-2222-4222-8222-222222222222";
const TARGET = "33333333-3333-4333-8333-333333333333";
const CARD = "44444444-4444-4444-8444-444444444444";
const KID1 = "55555555-5555-4555-8555-555555555555";
const KID2 = "66666666-6666-4666-8666-666666666666";
const OWNER = "77777777-7777-4777-8777-777777777777";
const OTHER_ADMIN = "88888888-8888-4888-8888-888888888888";

function seed(opts: FakeOptions = {}, people: Row[] = []) {
  h.db = fakeDb(
    {
      profiles: [
        { id: ADMIN, role: "admin", is_super_admin: false },
        { id: EDITOR, role: "editor", is_super_admin: false },
        { id: TARGET, role: "viewer", is_super_admin: false },
        { id: OWNER, role: "admin", is_super_admin: true },
        { id: OTHER_ADMIN, role: "admin", is_super_admin: false },
      ],
      people,
    },
    opts,
  );
}

const form = (o: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, v);
  return fd;
};

beforeEach(() => {
  vi.clearAllMocks();
  canBecomeAdmin.mockResolvedValue(true);
  h.userId = ADMIN;
  seed();
});

describe("updateUserRole", () => {
  test("invalid input is refused before any query", async () => {
    expect(await updateUserRole(null, form({ userId: "nope", role: "admin" }))).toMatchObject({ success: false });
    expect(await updateUserRole(null, form({ userId: TARGET, role: "owner" }))).toMatchObject({ success: false });
    expect(h.db.log).toEqual([]);
  });

  test("signed out: sent to /login", async () => {
    h.userId = null;
    await expect(updateUserRole(null, form({ userId: TARGET, role: "editor" }))).rejects.toMatchObject({ to: "/login" });
    expect(h.db.log).toEqual([]);
  });

  test("a non-admin caller is refused and nothing changes", async () => {
    h.userId = EDITOR;
    expect(await updateUserRole(null, form({ userId: TARGET, role: "admin" }))).toEqual({ success: false, error: "Forbidden." });
    expect(h.db.writes()).toEqual([]);
  });

  test("a caller whose profile can't be read is refused (fails closed)", async () => {
    seed({ fail: (t, op) => (t === "profiles" && op === "select" ? new Error("connection lost") : null) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await updateUserRole(null, form({ userId: TARGET, role: "editor" }))).toEqual({ success: false, error: "Forbidden." });
    expect(h.db.writes()).toEqual([]);
  });

  test("a PIN-only account can't be made an admin", async () => {
    h.userId = OWNER;
    canBecomeAdmin.mockResolvedValue(false);
    expect(await updateUserRole(null, form({ userId: TARGET, role: "admin" }))).toEqual({ success: false, error: "Needs an email first." });
    expect(canBecomeAdmin).toHaveBeenCalledWith(TARGET);
    expect(h.db.writes()).toEqual([]);
  });

  test("an admin changes the role", async () => {
    expect(await updateUserRole(null, form({ userId: TARGET, role: "editor" }))).toEqual({ success: true });
    expect(h.db.tables.profiles.find((p) => p.id === TARGET)?.role).toBe("editor");
    expect(canBecomeAdmin).not.toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/admin");
  });

  test("a database refusal (e.g. a role guard) comes back as a plain message", async () => {
    seed({ fail: (t, op) => (t === "profiles" && op === "update" ? pgError("42501", "Only a super admin can change an admin.", "super_admin_required") : null) });
    expect(await updateUserRole(null, form({ userId: TARGET, role: "editor" }))).toEqual({
      success: false,
      error: "Only the owner can make or remove admins.",
    });
    seed({ fail: (t, op) => (t === "profiles" && op === "update" ? pgError("P0001", "cannot remove the last admin", "last_admin") : null) });
    expect(await updateUserRole(null, form({ userId: TARGET, role: "editor" }))).toEqual({
      success: false,
      error: "There must always be at least one admin. Make someone else an admin first.",
    });
  });

  test("any other database error is a generic message, never the database's own text", async () => {
    seed({
      fail: (t, op) =>
        t === "profiles" && op === "update" ? pgError("23514", 'new row for relation "profiles" violates check constraint "x" secret-detail') : null,
    });
    const r = await updateUserRole(null, form({ userId: TARGET, role: "editor" }));
    expect(r).toEqual({ success: false, error: "Couldn't change the role. Please try again." });
    expect(JSON.stringify(r)).not.toContain("secret-detail");
    seed({ fail: (t, op) => (t === "profiles" && op === "update" ? new Error("Failed query: update … params: secret-detail") : null) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await updateUserRole(null, form({ userId: TARGET, role: "editor" }))).toEqual({
      success: false,
      error: "Couldn't change the role. Please try again.",
    });
  });

  test("an update RLS skipped (no row changed) is a failure, not a success", async () => {
    seed({ canWrite: (t) => t !== "profiles" });
    expect(await updateUserRole(null, form({ userId: TARGET, role: "editor" }))).toEqual({
      success: false,
      error: "Couldn't change the role. Please try again.",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  test("owner rule (canActOn change_role): a normal admin can't make or remove admins, nothing is written", async () => {
    expect(await updateUserRole(null, form({ userId: TARGET, role: "admin" }))).toEqual({
      success: false,
      error: "Only the owner can make or remove admins.",
    });
    expect(await updateUserRole(null, form({ userId: OTHER_ADMIN, role: "viewer" }))).toEqual({
      success: false,
      error: "Only the owner can make or remove admins.",
    });
    expect(canBecomeAdmin).not.toHaveBeenCalled();
    expect(h.db.writes()).toEqual([]);
  });

  test("nobody changes the owner's account, not even the owner through this form", async () => {
    for (const caller of [ADMIN, OWNER]) {
      h.userId = caller;
      expect(await updateUserRole(null, form({ userId: OWNER, role: "viewer" }))).toEqual({
        success: false,
        error: "The owner's account can't be changed.",
      });
    }
    expect(h.db.writes()).toEqual([]);
  });

  test("the owner makes and removes admins", async () => {
    h.userId = OWNER;
    expect(await updateUserRole(null, form({ userId: TARGET, role: "admin" }))).toEqual({ success: true });
    expect(canBecomeAdmin).toHaveBeenCalledWith(TARGET);
    expect(await updateUserRole(null, form({ userId: OTHER_ADMIN, role: "editor" }))).toEqual({ success: true });
    expect(h.db.tables.profiles.find((p) => p.id === TARGET)?.role).toBe("admin");
    expect(h.db.tables.profiles.find((p) => p.id === OTHER_ADMIN)?.role).toBe("editor");
  });

  test("a missing target or an unchanged role writes nothing", async () => {
    expect(await updateUserRole(null, form({ userId: "99999999-9999-4999-8999-999999999999", role: "editor" }))).toEqual({
      success: false,
      error: "That member no longer exists.",
    });
    expect(await updateUserRole(null, form({ userId: TARGET, role: "viewer" }))).toEqual({
      success: false,
      error: "That's already their role.",
    });
    expect(h.db.writes()).toEqual([]);
  });
});

describe("saveCardOffset", () => {
  const card = () => [{ id: CARD, pos_x: null, pos_y: 3, deleted_at: null }];

  test("bad input is refused before any query", async () => {
    for (const [id, offset] of [["x", 1], [CARD, Number.NaN], [CARD, 100_001]] as const) {
      expect(await saveCardOffset(id, offset)).toEqual({ success: false, error: "Invalid position." });
    }
    expect(h.db.log).toEqual([]);
  });

  test("stores the rounded sideways offset and clears pos_y", async () => {
    seed({}, card());
    expect(await saveCardOffset(CARD, 12.6)).toEqual({ success: true });
    expect(h.db.tables.people[0]).toMatchObject({ pos_x: 13, pos_y: null });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  test("a card outside the close family (RLS skips it) or a deleted one is a refusal", async () => {
    seed({ canWrite: () => false }, card());
    expect(await saveCardOffset(CARD, 5)).toEqual({ success: false, error: "You can only move cards in your own close family." });
    seed({}, [{ ...card()[0], deleted_at: "2026-01-01T00:00:00+00:00" }]);
    expect(await saveCardOffset(CARD, 5)).toEqual({ success: false, error: "You can only move cards in your own close family." });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("saveChildrenOrder", () => {
  test("bad lists are refused before any query", async () => {
    for (const kids of [[], [KID1, KID1], ["x"], "nope" as unknown as string[]]) {
      expect(await saveChildrenOrder(CARD, kids)).toEqual({ success: false, error: "Invalid order." });
    }
    expect(await saveChildrenOrder("x", [KID1])).toEqual({ success: false, error: "Invalid order." });
    expect(h.db.log).toEqual([]);
  });

  test("calls set_children_order as the member with the parent and the whole list as one array, in order", async () => {
    seed({ call: () => [] });
    expect(await saveChildrenOrder(CARD, [KID2, KID1])).toEqual({ success: true });
    expect(h.db.writes()).toEqual([expect.objectContaining({ op: "call", table: "set_children_order", args: [CARD, [KID2, KID1]] })]);
    expect(revalidatePath).toHaveBeenCalledWith("/person/[id]", "page");
  });

  test.each([
    ["42501", "You can only change the order in your own close family."],
    ["42883", "Birth order isn't switched on yet. Please try again later."],
    ["22023", "Couldn't save the order."],
  ])("error %s -> %s", async (code, message) => {
    seed({ call: () => { throw pgError(code, "db says no"); } });
    expect(await saveChildrenOrder(CARD, [KID1])).toEqual({ success: false, error: message });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("autoLayoutAll", () => {
  const tree = () => [
    { id: CARD, pos_x: 10, pos_y: null },
    { id: KID1, pos_x: null, pos_y: 4 },
    { id: KID2, pos_x: null, pos_y: null },
  ];

  test("signed out: asked to sign in, nothing read", async () => {
    h.userId = null;
    expect(await autoLayoutAll()).toEqual({ success: false, error: "Please sign in first." });
    expect(h.db.log).toEqual([]);
  });

  test("only admins may reset everyone's positions", async () => {
    h.userId = EDITOR;
    seed({}, tree());
    expect(await autoLayoutAll()).toEqual({ success: false, error: "Only admins can tidy up the whole tree." });
    expect(h.db.writes()).toEqual([]);
  });

  test("an admin clears every nudged card (and only those)", async () => {
    seed({}, tree());
    expect(await autoLayoutAll()).toEqual({ success: true });
    expect(h.db.tables.people.every((p) => p.pos_x === null && p.pos_y === null)).toBe(true);
    expect(h.db.writes("people")[0].rows.map((r) => r.id).sort()).toEqual([CARD, KID1].sort());
  });

  test("a database error comes back as its message", async () => {
    seed({ fail: (t, op) => (t === "people" && op === "update" ? pgError("57014", "canceling statement due to statement timeout") : null) }, tree());
    expect(await autoLayoutAll()).toEqual({ success: false, error: "canceling statement due to statement timeout" });
  });
});
