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

const OTHER = "33333333-3333-4333-8333-333333333333";
const ADMIN = "22222222-2222-4222-8222-222222222222";

const db: FakeDb = {};
const state = {
  dbDown: false,
  signInFails: false,
  execute: (() => []) as (q: unknown) => Row[],
  /** withService calls (each one is one transaction). */
  transactions: 0,
  /** Make a delete on the session table fail (the transaction then throws). */
  sessionDeleteFails: false,
};
const signIns: Array<{ email: string; password: string; asPin: boolean }> = [];
let inPinSignIn = false;

// Count hash verifications (the real function still runs).
const verifies = vi.hoisted(() => ({ n: 0 }));
vi.mock("@/lib/auth/password", async (orig) => {
  const real = await orig<typeof import("@/lib/auth/password")>();
  return {
    ...real,
    verifyStoredPassword: async (input: { hash: string; password: string }) => {
      verifies.n++;
      return real.verifyStoredPassword(input);
    },
  };
});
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
      state.transactions++;
      const tx = fakeTx(db, () => ({}), (q) => state.execute(q));
      const { tableName } = await import("@/tests/stubs/fake-drizzle");
      return fn({
        ...tx,
        delete: (table: Parameters<typeof tx.delete>[0]) => {
          if (state.sessionDeleteFails && tableName(table) === "session") throw new Error("session delete failed");
          return tx.delete(table);
        },
      });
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
  db.session = [
    { id: "s-current", user_id: U },
    { id: "s-phone", user_id: U },
    { id: "s-laptop", user_id: U },
    { id: "s-someone-else", user_id: OTHER },
  ];
  state.transactions = 0;
  state.sessionDeleteFails = false;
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

  it("no account costs the same work as a real account's wrong PIN: one credential read, two hash checks", async () => {
    seedCredential(await hashPassword(newDerived()));
    const cost = async (id: string) => {
      state.transactions = 0;
      verifies.n = 0;
      expect(await accounts.checkPin(id, "9999")).toBe("wrong");
      return { reads: state.transactions, hashChecks: verifies.n };
    };
    const existingWrong = await cost(U);
    expect(existingWrong).toEqual({ reads: 1, hashChecks: 2 });
    expect(await cost(accounts.DUMMY_ID)).toEqual(existingWrong);
    expect(await cost("44444444-4444-4444-8444-444444444444")).toEqual(existingWrong); // no credential row
  }, 30_000); // seven real scrypt runs: slow on a busy machine

  it("the dummy id never matches, even if a credential row were stored under it", async () => {
    db.account = [{ id: "a0", user_id: accounts.DUMMY_ID, account_id: accounts.DUMMY_ID, provider_id: "credential", password: await hashPassword(derivePinPassword(accounts.DUMMY_ID, PIN, NEW)) }];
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
    await accounts.replaceOwnPin(U, "2468", "s-current");
    expect(await verifyStoredPassword({ hash: String(credential()?.password), password: newDerived("2468") })).toBe(true);
    expect(db.profiles[0].pin_must_change).toBe(false);
  });

  it("resetPinByAdmin: new derivation, pin_must_change set; creates the credential if missing", async () => {
    await accounts.resetPinByAdmin(ADMIN, U, "8642");
    expect(db.account).toHaveLength(1);
    expect(credential()).toMatchObject({ account_id: U, provider_id: "credential" });
    expect(await verifyStoredPassword({ hash: String(credential()?.password), password: newDerived("8642") })).toBe(true);
    expect(db.profiles[0].pin_must_change).toBe(true);
  });
});

describe("a new PIN signs the account out (in the credential's own transaction)", () => {
  const sessionIds = () => db.session.map((s) => s.id).sort();

  it("replaceOwnPin: every OTHER session of the account ends; the caller's and other members' stay", async () => {
    seedCredential(await hashPassword(newDerived()));
    await accounts.replaceOwnPin(U, "2468", "s-current");
    expect(sessionIds()).toEqual(["s-current", "s-someone-else"]);
    expect(state.transactions).toBe(1);
  });

  it("resetPinByAdmin: EVERY session of the member ends (the admin's and others' stay)", async () => {
    db.session.push({ id: "s-admin", user_id: ADMIN });
    await accounts.resetPinByAdmin(ADMIN, U, "8642");
    expect(sessionIds()).toEqual(["s-admin", "s-someone-else"]);
    expect(state.transactions).toBe(1);
  });

  it("convertToPin: every OTHER session ends; the caller's stays", async () => {
    db.profiles = [{ id: U, login_method: "email", pin_must_change: false }];
    db.user = [{ id: U, name: "Old Name", email: "omar@example.com" }];
    const identity = { firstName: "Omar", lastName: "Haddad", nameKey: "omar haddad", dateOfBirth: "1990-04-12" };
    expect(await accounts.convertToPin(U, identity, "1357", "s-current")).toBe("ok");
    expect(sessionIds()).toEqual(["s-current", "s-someone-else"]);
    expect(await verifyStoredPassword({ hash: String(credential()?.password), password: newDerived("1357") })).toBe(true);
    expect(state.transactions).toBe(1);
  });

  it("convertToPin on an account that is no longer an email account changes nothing, sessions included", async () => {
    const identity = { firstName: "Omar", lastName: "Haddad", nameKey: "omar haddad", dateOfBirth: "1990-04-12" };
    expect(await accounts.convertToPin(U, identity, "1357", "s-current")).toBe("not_email");
    expect(sessionIds()).toEqual(["s-current", "s-laptop", "s-phone", "s-someone-else"]);
    expect(credential()).toBeUndefined();
  });

  it("if the sessions can't be ended the write fails (the caller reports failure, never a half-done change)", async () => {
    seedCredential(await hashPassword(newDerived()));
    state.sessionDeleteFails = true;
    await expect(accounts.replaceOwnPin(U, "2468", "s-current")).rejects.toThrow();
    await expect(accounts.resetPinByAdmin(ADMIN, U, "8642")).rejects.toThrow();
    db.profiles = [{ id: U, login_method: "email", pin_must_change: false }];
    const identity = { firstName: "Omar", lastName: "Haddad", nameKey: "omar haddad", dateOfBirth: "1990-04-12" };
    await expect(accounts.convertToPin(U, identity, "1357", "s-current")).rejects.toThrow();
    expect(db.session).toHaveLength(4);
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
