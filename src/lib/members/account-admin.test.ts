import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeDb, Row } from "@/tests/stubs/fake-drizzle";

// Invitations and deletions on Better Auth's tables, against an in-memory database.

const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const db: FakeDb = {};
const state = {
  emailFails: false,
  verifications: [] as Array<{ identifier: string; value: string; expiresAt: Date }>,
  emails: [] as Array<{ to: string; kind: string; link: string }>,
  deleted: [] as string[],
};

vi.mock("drizzle-orm", async (orig) => ({
  ...(await orig<typeof import("drizzle-orm")>()),
  ...(await import("@/tests/stubs/fake-drizzle")).predicates,
}));
vi.mock("@/lib/db/service", async () => {
  const { fakeTx } = await import("@/tests/stubs/fake-drizzle");
  // create_member_profile(...) makes the profile row for the newest user.
  const execute = (): Row[] => {
    const u = db.user?.at(-1);
    if (u) (db.profiles ??= []).push({ id: u.id, email: u.email, role: "editor", approved_at: null, person_id: null });
    return [];
  };
  return { withService: async (_actor: string | null, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx(db, () => ({}), execute)) };
});
vi.mock("@/lib/db/client", () => ({ withUser: async () => ({ rows: [] }) }));
vi.mock("@/lib/auth/server", () => ({
  authContext: async () => ({
    internalAdapter: {
      createVerificationValue: async (v: { identifier: string; value: string; expiresAt: Date }) => {
        state.verifications.push(v);
        (db.verification ??= []).push({ identifier: v.identifier, value: v.value });
      },
      deleteUser: async (id: string) => {
        state.deleted.push(id);
      },
    },
  }),
}));
vi.mock("@/lib/auth/emails", () => ({
  sendAuthEmail: async (to: string, kind: string, link: string) => {
    if (state.emailFails) throw new Error("Resend 500");
    state.emails.push({ to, kind, link });
  },
}));

const admin = await import("./account-admin");

const invite = (over: Partial<Parameters<typeof admin.inviteAccount>[0]> = {}) =>
  admin.inviteAccount({
    adminId: ADMIN,
    email: "New.Person@Example.com",
    fullName: "New Person",
    dateOfBirth: null,
    role: "editor",
    approveNow: true,
    personId: null,
    redirectTo: "https://www.bigfatfamilytree.com.au/update-password",
    ...over,
  });

beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k];
  db.user = [];
  db.profiles = [];
  db.account = [];
  db.audit_log = [];
  state.emailFails = false;
  state.verifications.length = 0;
  state.emails.length = 0;
  state.deleted.length = 0;
});

describe("inviteAccount", () => {
  it("creates a passwordless account with its profile, then emails a 24-hour set-password link", async () => {
    const before = Date.now();
    const res = await invite();
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(db.user).toEqual([expect.objectContaining({ id: res.profileId, email: "new.person@example.com", email_verified: false })]);
    expect(db.account).toEqual([]); // no usable password until the link is used
    expect(db.profiles[0]).toMatchObject({ id: res.profileId, role: "editor", approved_by: ADMIN });
    expect(db.profiles[0].approved_at).toBeTruthy();

    const [v] = state.verifications;
    expect(v.identifier).toMatch(/^reset-password:[A-Za-z0-9_-]{43}$/);
    expect(v.value).toBe(res.profileId);
    expect(v.expiresAt.getTime() - before).toBeGreaterThanOrEqual(admin.INVITE_TTL_MS - 1000);
    expect(v.expiresAt.getTime() - before).toBeLessThanOrEqual(admin.INVITE_TTL_MS + 1000);

    const [mail] = state.emails;
    expect(mail).toMatchObject({ to: "new.person@example.com", kind: "invite" });
    const link = new URL(mail.link);
    expect(link.origin).toBe("https://www.bigfatfamilytree.com.au");
    expect(link.pathname).toBe(`/api/auth/reset-password/${v.identifier.slice("reset-password:".length)}`);
    expect(link.searchParams.get("callbackURL")).toBe("/update-password");

    expect(db.audit_log).toEqual([expect.objectContaining({ actor_id: ADMIN, row_id: res.profileId, operation: "insert" })]);
    expect(JSON.stringify(db.audit_log)).not.toContain("example.com");
  });

  it("not approved now: no approval stamped (an admin invite is always approved)", async () => {
    const res = await invite({ approveNow: false });
    expect(res.ok && db.profiles[0].approved_at).toBeFalsy();
    const adminInvite = await invite({ email: "boss@example.com", approveNow: false, role: "admin" });
    expect(adminInvite.ok).toBe(true);
    expect(db.profiles.find((p) => p.email === "boss@example.com")?.approved_at).toBeTruthy();
  });

  it("an address that already has an account is 'exists' (case-insensitive), and nothing is sent", async () => {
    db.user = [{ id: "u-old", email: "new.person@example.com" }];
    expect(await invite()).toEqual({ ok: false, reason: "exists", profileId: "u-old" });
    expect(state.emails).toHaveLength(0);
  });

  it("if the email can't be sent, the account and its token are removed again", async () => {
    state.emailFails = true;
    const res = await invite();
    expect(res).toMatchObject({ ok: false, reason: "failed" });
    expect(db.user).toEqual([]);
    expect(db.verification).toEqual([]);
  });

  it("links the person when asked", async () => {
    const res = await invite({ personId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" });
    expect(res).toEqual({ ok: true, profileId: expect.any(String) });
    expect(db.profiles[0].person_id).toBe("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  });
});

describe("deleteAccount / canBecomeAdmin", () => {
  it("audits first (without the email), then deletes through Better Auth", async () => {
    const res = await admin.deleteAccount({ adminId: ADMIN, profileId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", snapshot: { full_name: "X", role: "editor" } });
    expect(res).toEqual({ ok: true });
    expect(state.deleted).toEqual(["cccccccc-cccc-4ccc-8ccc-cccccccccccc"]);
    expect(db.audit_log).toEqual([expect.objectContaining({ operation: "delete", before: { full_name: "X", role: "editor" } })]);
  });

  it("only an account with a real email can become an admin", async () => {
    db.user = [
      { id: "real", email: "someone@example.com" },
      { id: "pin", email: "m-pin@members.bigfatfamilytree.com.au" },
    ];
    expect(await admin.canBecomeAdmin("real")).toBe(true);
    expect(await admin.canBecomeAdmin("pin")).toBe(false);
    expect(await admin.canBecomeAdmin("missing")).toBe(false);
  });
});
