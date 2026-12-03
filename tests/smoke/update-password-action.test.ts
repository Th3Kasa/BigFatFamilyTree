import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeDb } from "@/tests/stubs/fake-drizzle";
import { verifyStoredPassword } from "@/lib/auth/password";

// /update-password for a signed-in account: only email accounts, only with a
// recent sign-in; the new password is scrypt and every OTHER session ends.

const U = "11111111-1111-4111-8111-111111111111";
const db: FakeDb = {};
const state = {
  signedIn: true,
  startedAt: new Date(),
  allowed: true,
  limited: false,
  upstashDown: false,
  limitCalls: [] as string[],
  audits: [] as unknown[],
};

vi.mock("drizzle-orm", async (orig) => ({
  ...(await orig<typeof import("drizzle-orm")>()),
  ...(await import("@/tests/stubs/fake-drizzle")).predicates,
}));
vi.mock("@/lib/db/service", async () => {
  const { fakeTx } = await import("@/tests/stubs/fake-drizzle");
  return { withService: async (_a: string | null, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx(db)) };
});
vi.mock("@/lib/ratelimit", () => ({
  // Fail-closed limiter only: a fail-open checkLimit here would be a regression.
  checkLimitStrict: async (key: string, id: string) => {
    state.limitCalls.push(`${key}|${id}`);
    if (state.upstashDown) return { success: false, unavailable: true, reset: 0, remaining: 0 };
    return { success: !state.limited, unavailable: false, reset: 0, remaining: state.limited ? 0 : 5 };
  },
}));
vi.mock("@/lib/auth/session", () => ({
  getCurrentSession: async () =>
    state.signedIn
      ? {
          user: { id: U, email: "admin@example.com", name: "Admin" },
          session: { id: "s-current", createdAt: state.startedAt, expiresAt: new Date(Date.now() + 1e9), authMethod: "magic_link" },
        }
      : null,
}));
vi.mock("@/lib/auth/server", () => ({ passwordSignInAllowed: async () => state.allowed }));
vi.mock("@/lib/members/account-admin", () => ({ writeAudit: async (e: unknown) => void state.audits.push(e) }));

const { setMyPassword, passwordPageRedirect } = await import("@/app/(auth)/update-password/actions");

beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k];
  db.account = [];
  db.session = [
    { id: "s-current", user_id: U },
    { id: "s-other-device", user_id: U },
    { id: "s-someone-else", user_id: "22222222-2222-4222-8222-222222222222" },
  ];
  state.signedIn = true;
  state.startedAt = new Date();
  state.allowed = true;
  state.limited = false;
  state.upstashDown = false;
  state.limitCalls.length = 0;
  state.audits.length = 0;
});

describe("setMyPassword", () => {
  it("sets a scrypt credential and signs out the account's other sessions only", async () => {
    expect(await setMyPassword("a good long password")).toEqual({ ok: true });
    const [cred] = db.account;
    expect(cred).toMatchObject({ user_id: U, account_id: U, provider_id: "credential" });
    expect(await verifyStoredPassword({ hash: String(cred.password), password: "a good long password" })).toBe(true);
    expect(db.session.map((s) => s.id).sort()).toEqual(["s-current", "s-someone-else"]);
    expect(JSON.stringify(state.audits)).not.toContain("a good long password");
  });

  it("refuses bad input before anything else", async () => {
    expect(await setMyPassword("short")).toEqual({ ok: false, code: "invalid" });
    expect(await setMyPassword("x".repeat(129))).toEqual({ ok: false, code: "invalid" });
    expect(await setMyPassword(12345678)).toEqual({ ok: false, code: "invalid" });
    expect(db.account).toEqual([]);
  });

  it("signed out, PIN accounts, stale sessions and rate limits change nothing", async () => {
    state.signedIn = false;
    expect(await setMyPassword("a good long password")).toEqual({ ok: false, code: "not_signed_in" });
    state.signedIn = true;
    state.allowed = false;
    expect(await setMyPassword("a good long password")).toEqual({ ok: false, code: "pin_account" });
    state.allowed = true;
    state.startedAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
    expect(await setMyPassword("a good long password")).toEqual({ ok: false, code: "stale_session" });
    state.startedAt = new Date();
    state.limited = true;
    expect(await setMyPassword("a good long password")).toEqual({ ok: false, code: "too_many" });
    expect(db.account).toEqual([]);
    expect(db.session).toHaveLength(3);
  });

  it("fails closed when the rate limiter is unreachable: busy, nothing written", async () => {
    state.upstashDown = true;
    expect(await setMyPassword("a good long password")).toEqual({ ok: false, code: "busy" });
    expect(state.limitCalls).toEqual([`generic|set-password:${U}`]);
    expect(db.account).toEqual([]);
    expect(db.session).toHaveLength(3);
    expect(state.audits).toEqual([]);
  });
});

describe("passwordPageRedirect", () => {
  it("sends a PIN account to Change my PIN; everyone else stays", async () => {
    expect(await passwordPageRedirect()).toBeNull();
    state.allowed = false;
    expect(await passwordPageRedirect()).toBe("/account/pin");
    state.signedIn = false;
    expect(await passwordPageRedirect()).toBeNull();
  });
});
