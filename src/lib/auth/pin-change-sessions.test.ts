import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { derivePinPassword } from "@/lib/auth/pin-crypto";
import { hashPassword, verifyStoredPassword } from "@/lib/auth/password";
import type { FakeDb } from "@/tests/stubs/fake-drizzle";

// A member changing (or setting up) their own PIN signs out every OTHER session
// of the account; the session they did it from stays. Real code under test:
// pin-session.ts changeOwnPin, pin-setup-session.ts setUpOwnPin and
// pin-accounts.ts, over an in-memory database.

const SECRET = "test-app-hmac-secret";
const U = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const MEMBER_EMAIL = "m-11111111-1111-4111-8111-111111111111@members.bigfatfamilytree.com.au";

const db: FakeDb = {};
const state = {
  email: MEMBER_EMAIL,
  authMethod: "pin" as string | null,
  startedAt: new Date(),
};

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "10.0.0.1" }) }));
vi.mock("@/lib/env", () => ({ env: () => ({ APP_HMAC_SECRET: SECRET, PIN_PEPPER_LEGACY: "legacy" }) }));
vi.mock("drizzle-orm", async (orig) => ({
  ...(await orig<typeof import("drizzle-orm")>()),
  ...(await import("@/tests/stubs/fake-drizzle")).predicates,
}));
vi.mock("@/lib/db/service", async () => {
  const { fakeTx } = await import("@/tests/stubs/fake-drizzle");
  return { withService: async (_a: string | null, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx(db)) };
});
vi.mock("@/lib/ratelimit", () => ({
  checkLimit: async () => ({ success: true }),
  checkLimitStrict: async () => ({ success: true, unavailable: false, reset: 0, remaining: 4 }),
  refundLimit: async () => {},
  resetLimit: async () => {},
}));
vi.mock("@/lib/auth/session", () => ({
  getCurrentSession: async () => ({
    user: { id: U, email: state.email, name: "Omar Haddad" },
    session: { id: "s-current", createdAt: state.startedAt, expiresAt: new Date(Date.now() + 1e9), authMethod: state.authMethod },
  }),
}));
vi.mock("@/lib/auth/server", () => ({
  runAsPinSignIn: async <T,>(fn: () => Promise<T>) => fn(),
  getAuth: () => ({ api: { signInEmail: async () => ({ token: "t" }) } }),
}));
vi.mock("@/lib/members/account-admin", () => ({ writeAudit: async () => {} }));
vi.mock("@/lib/auth/family-pin", () => ({ getOrCreateFamilyPin: async () => "123456" }));
vi.mock("@/lib/auth/pin-device-store", () => ({
  clearDeviceCookie: async () => {},
  lookupRememberedDevice: async () => null,
  rememberDevice: async () => {},
  revokeDevices: async () => {},
  touchDevice: async () => {},
}));

const derived = (pin: string) => derivePinPassword(U, pin, SECRET);
const sessionIds = () => db.session.map((s) => s.id).sort();
const storedHash = () => String(db.account.find((r) => r.user_id === U)?.password);

// pin-session pulls in a large module graph; load it once, off the 5 s test clock.
beforeAll(async () => {
  await import("@/lib/auth/pin-session");
  await import("@/lib/auth/pin-setup-session");
}, 60_000);

beforeEach(async () => {
  for (const k of Object.keys(db)) delete db[k];
  db.session = [
    { id: "s-current", user_id: U },
    { id: "s-stolen-phone", user_id: U },
    { id: "s-old-laptop", user_id: U },
    { id: "s-someone-else", user_id: OTHER },
  ];
  db.account = [{ id: "a1", user_id: U, account_id: U, provider_id: "credential", password: await hashPassword(derived("4827")) }];
  db.profiles = [
    {
      id: U,
      role: "editor",
      is_super_admin: false,
      login_method: "pin",
      first_name: "Omar",
      last_name: "Haddad",
      full_name: "Omar Haddad",
      display_name: "Omar",
      name_key: "omar haddad",
      date_of_birth: "1990-04-12",
      pin_must_change: false,
    },
  ];
  db.user = [{ id: U, name: "Omar Haddad", email: MEMBER_EMAIL }];
  state.email = MEMBER_EMAIL;
  state.authMethod = "pin";
  state.startedAt = new Date();
});

describe("Change my PIN", () => {
  it("signs out every other session of the account; this one stays", async () => {
    const { changeOwnPin } = await import("@/lib/auth/pin-session");
    const res = await changeOwnPin({ oldPin: "4827", newPin: "5913", newPinConfirm: "5913" }, "en");
    expect(res).toMatchObject({ ok: true });
    expect(sessionIds()).toEqual(["s-current", "s-someone-else"]);
    expect(await verifyStoredPassword({ hash: storedHash(), password: derived("5913") })).toBe(true);
  });

  it("a wrong old PIN changes nothing and signs nobody out", async () => {
    const { changeOwnPin } = await import("@/lib/auth/pin-session");
    const res = await changeOwnPin({ oldPin: "1593", newPin: "5913", newPinConfirm: "5913" }, "en");
    expect(res).toMatchObject({ ok: false });
    expect(db.session).toHaveLength(4);
    expect(await verifyStoredPassword({ hash: storedHash(), password: derived("4827") })).toBe(true);
  });
});

describe("Set up a PIN from an email sign-in", () => {
  it("recover (PIN account, fresh email-link session): other sessions end; this one stays", async () => {
    const { setUpOwnPin } = await import("@/lib/auth/pin-setup-session");
    state.email = "omar@example.com";
    state.authMethod = "magic_link";
    const res = await setUpOwnPin(
      { firstName: "Omar", lastName: "Haddad", dateOfBirth: "1990-04-12", pin: "5913", pinConfirm: "5913" },
      "en",
    );
    expect(res).toMatchObject({ ok: true });
    expect(sessionIds()).toEqual(["s-current", "s-someone-else"]);
    expect(await verifyStoredPassword({ hash: storedHash(), password: derived("5913") })).toBe(true);
  });

  it("convert (email account, fresh session): other sessions end; this one stays", async () => {
    const { setUpOwnPin } = await import("@/lib/auth/pin-setup-session");
    state.email = "omar@example.com";
    state.authMethod = "password";
    db.profiles[0].login_method = "email";
    db.profiles[0].name_key = null;
    const res = await setUpOwnPin(
      { firstName: "Omar", lastName: "Haddad", dateOfBirth: "1990-04-12", pin: "5913", pinConfirm: "5913" },
      "en",
    );
    expect(res).toMatchObject({ ok: true });
    expect(db.profiles[0].login_method).toBe("pin");
    expect(sessionIds()).toEqual(["s-current", "s-someone-else"]);
  });

  it("a recover without a recent email link is refused and signs nobody out", async () => {
    const { setUpOwnPin } = await import("@/lib/auth/pin-setup-session");
    state.email = "omar@example.com";
    state.authMethod = "pin";
    const res = await setUpOwnPin(
      { firstName: "Omar", lastName: "Haddad", dateOfBirth: "1990-04-12", pin: "5913", pinConfirm: "5913" },
      "en",
    );
    expect(res).toMatchObject({ ok: false, code: "link_required" });
    expect(db.session).toHaveLength(4);
  });
});
