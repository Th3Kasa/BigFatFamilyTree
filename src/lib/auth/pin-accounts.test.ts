import { beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { derivePinPassword } from "@/lib/auth/pin-crypto";
import { hashPassword, isLegacyBcryptHash, verifyStoredPassword } from "@/lib/auth/password";
import type { FakeDb, Row } from "@/tests/stubs/fake-drizzle";

// The PIN credential half against an in-memory database: the pre-migration
// derivation (PIN_PEPPER_LEGACY, stored by Supabase as bcrypt) still signs in
// and is rewritten to scrypt of the APP_HMAC_SECRET derivation; every write
// uses the new derivation.

const NEW = "new-app-hmac-secret";
const OLD = "old-supabase-service-role-key";
const U = "11111111-1111-4111-8111-111111111111";
const PIN = "4821";

const db: FakeDb = {};
const state = { dbDown: false, signInFails: false, execute: (() => []) as (q: unknown) => Row[] };
const signIns: Array<{ email: string; password: string; asPin: boolean }> = [];
let inPinSignIn = false;

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "10.0.0.1" }) }));
vi.mock("@/lib/env", () => ({ env: () => ({ APP_HMAC_SECRET: NEW, PIN_PEPPER_LEGACY: OLD }) }));
vi.mock("drizzle-orm", async (orig) => ({
  ...(await orig<typeof import("drizzle-orm")>()),
  ...(await import("@/tests/stubs/fake-drizzle")).predicates,
}));
vi.mock("@/lib/db/service", async () => {
  const { fakeTx } = await import("@/tests/stubs/fake-drizzle");
  return {
    withService: async (_actor: string | null, fn: (tx: unknown) => Promise<unknown>) => {
      if (state.dbDown) throw new Error("connection refused");
      return fn(fakeTx(db, () => ({}), (q) => state.execute(q)));
    },
  };
});
vi.mock("@/lib/auth/server", () => ({
  runAsPinSignIn: async <T,>(fn: () => Promise<T>) => {
    inPinSignIn = true;
    try {
      return await fn();
    } finally {
      inPinSignIn = false;
    }
  },
  getAuth: () => ({
    api: {
      signInEmail: async ({ body }: { body: { email: string; password: string } }) => {
        signIns.push({ email: body.email, password: body.password, asPin: inPinSignIn });
        if (state.signInFails) throw new Error("Invalid email or password");
        return { token: "t" };
      },
    },
  }),
}));

const accounts = await import("./pin-accounts");
const newDerived = (pin = PIN) => derivePinPassword(U, pin, NEW);
const oldDerived = (pin = PIN) => derivePinPassword(U, pin, OLD);
const credential = () => db.account?.find((r) => r.user_id === U && r.provider_id === "credential");

function seedCredential(password: string) {
  db.account = [{ id: "a1", user_id: U, account_id: U, provider_id: "credential", password }];
}

beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k];
  db.profiles = [{ id: U, login_method: "pin", pin_must_change: false }];
  state.dbDown = false;
  state.signInFails = false;
  state.execute = () => [];
  signIns.length = 0;
});

describe("checkPin: either derivation verifies", () => {
  it("a Supabase bcrypt hash of the legacy derivation is 'legacy'", async () => {
    seedCredential(bcrypt.hashSync(oldDerived(), 4));
    expect(await accounts.checkPin(U, PIN)).toBe("legacy");
    expect(await accounts.checkPin(U, "9999")).toBe("wrong");
  });

  it("a scrypt hash of the new derivation is 'current'", async () => {
    seedCredential(await hashPassword(newDerived()));
    expect(await accounts.checkPin(U, PIN)).toBe("current");
    expect(await accounts.checkPin(U, "9999")).toBe("wrong");
  });

  it("no credential, or the dummy id, is 'wrong' (the same work is still done)", async () => {
    expect(await accounts.checkPin(U, PIN)).toBe("wrong");
    expect(await accounts.checkPin(accounts.DUMMY_ID, PIN)).toBe("wrong");
  });

  it("an unreadable database throws (the caller answers 'busy', never 'wrong')", async () => {
    state.dbDown = true;
    await expect(accounts.checkPin(U, PIN)).rejects.toThrow();
  });
});

describe("signInPinAccount", () => {
  it("legacy PIN: signs in, and the credential becomes scrypt(new derivation)", async () => {
    seedCredential(bcrypt.hashSync(oldDerived(), 4));
    expect(await accounts.signInPinAccount(U, "m-x@members.bigfatfamilytree.com.au", PIN)).toBe("ok");

    const stored = String(credential()?.password);
    expect(isLegacyBcryptHash(stored)).toBe(false);
    expect(await verifyStoredPassword({ hash: stored, password: newDerived() })).toBe(true);
    expect(await verifyStoredPassword({ hash: stored, password: oldDerived() })).toBe(false);
    // The session is started with the password the credential now holds, marked as a PIN sign-in.
    expect(signIns).toEqual([{ email: "m-x@members.bigfatfamilytree.com.au", password: newDerived(), asPin: true }]);
    // The next sign-in is a plain "current" match.
    expect(await accounts.checkPin(U, PIN)).toBe("current");
  });

  it("a wrong PIN changes nothing and starts no session", async () => {
    const legacy = bcrypt.hashSync(oldDerived(), 4);
    seedCredential(legacy);
    expect(await accounts.signInPinAccount(U, "m-x@x", "1357")).toBe("wrong");
    expect(credential()?.password).toBe(legacy);
    expect(signIns).toHaveLength(0);
  });

  it("the PIN itself is never the password sent to Better Auth", async () => {
    seedCredential(await hashPassword(newDerived()));
    await accounts.signInPinAccount(U, "m-x@x", PIN);
    expect(signIns[0].password).not.toBe(PIN);
    expect(signIns[0].password).toBe(newDerived());
  });

  it("database down or a failed session start is 'busy', not 'wrong'", async () => {
    seedCredential(await hashPassword(newDerived()));
    state.signInFails = true;
    expect(await accounts.signInPinAccount(U, "m-x@x", PIN)).toBe("busy");
    state.signInFails = false;
    state.dbDown = true;
    expect(await accounts.signInPinAccount(U, "m-x@x", PIN)).toBe("busy");
  });
});

describe("PIN writes always use the new derivation", () => {
  it("replaceOwnPin: new derivation, pin_must_change cleared", async () => {
    seedCredential(bcrypt.hashSync(oldDerived(), 4));
    db.profiles[0].pin_must_change = true;
    await accounts.replaceOwnPin(U, "2468");
    expect(await verifyStoredPassword({ hash: String(credential()?.password), password: newDerived("2468") })).toBe(true);
    expect(db.profiles[0].pin_must_change).toBe(false);
  });

  it("resetPinByAdmin: new derivation, pin_must_change set; creates the credential if missing", async () => {
    await accounts.resetPinByAdmin("22222222-2222-4222-8222-222222222222", U, "8642");
    expect(db.account).toHaveLength(1);
    expect(credential()).toMatchObject({ account_id: U, provider_id: "credential" });
    expect(await verifyStoredPassword({ hash: String(credential()?.password), password: newDerived("8642") })).toBe(true);
    expect(db.profiles[0].pin_must_change).toBe(true);
  });
});

describe("createPinMember (join)", () => {
  it("creates the user, a credential with the new derivation and the PIN profile", async () => {
    const executed: unknown[] = [];
    state.execute = (q) => (executed.push(q), []);
    const res = await accounts.createPinMember({ firstName: "Mona", dateOfBirth: null, nameKey: "mona", pin: "2580" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.email).toMatch(/^m-[0-9a-f-]{36}@members\.bigfatfamilytree\.com\.au$/);
    expect(db.user).toEqual([expect.objectContaining({ id: res.userId, email: res.email, email_verified: true, name: "Mona" })]);
    const cred = db.account?.find((r) => r.user_id === res.userId);
    expect(await verifyStoredPassword({ hash: String(cred?.password), password: derivePinPassword(res.userId, "2580", NEW) })).toBe(true);
    expect(executed).toHaveLength(1); // public.create_member_profile(...)
  });

  it("a lost race on the same name + birthday is 'duplicate'", async () => {
    state.execute = () => {
      throw Object.assign(new Error("db"), {
        code: "23505",
        message: 'duplicate key value violates unique constraint "profiles_pin_identity_uidx"',
      });
    };
    expect(await accounts.createPinMember({ firstName: "Mona", dateOfBirth: "1990-01-01", nameKey: "mona", pin: "2580" })).toEqual({
      ok: false,
      reason: "duplicate",
    });
  });

  it("any other failure is 'failed'", async () => {
    state.dbDown = true;
    expect(await accounts.createPinMember({ firstName: "Mona", dateOfBirth: null, nameKey: "mona", pin: "2580" })).toEqual({
      ok: false,
      reason: "failed",
    });
  });
});
