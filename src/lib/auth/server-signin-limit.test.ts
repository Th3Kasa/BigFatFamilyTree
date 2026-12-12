import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

// The per-account limit on email + password sign-in, through the REAL Better
// Auth instance from src/lib/auth/server.ts (its hooks included) over Better Auth's
// in-memory adapter. Upstash is replaced by in-memory counters.

const mem = vi.hoisted(() => ({
  db: { user: [], session: [], account: [], verification: [] } as Record<string, Array<Record<string, unknown>>>,
  counters: new Map<string, number>(),
  limits: { signInAccount: 10, signInAccountDay: 30 } as Record<string, number>,
  upstashDown: false,
  checked: [] as string[],
}));

vi.mock("@/lib/env", () => ({
  env: () => ({
    BETTER_AUTH_SECRET: "test-better-auth-secret-0123456789abcdef",
    BETTER_AUTH_URL: "http://localhost:3000",
    APP_HMAC_SECRET: "test-app-hmac-secret",
  }),
}));
vi.mock("@/lib/db/service", () => ({
  serviceDbForAuth: () => ({}),
  withService: async () => {
    throw new Error("not used here");
  },
}));
vi.mock("better-auth/adapters/drizzle", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return { drizzleAdapter: () => memoryAdapter(mem.db) };
});
// Outside a Next request there are no cookies to set.
vi.mock("better-auth/next-js", () => ({ nextCookies: () => ({ id: "next-cookies" }) }));
vi.mock("@/lib/auth/bootstrap", () => ({ bootstrapAdminEmails: () => new Set<string>(), isBootstrapAdmin: () => false }));
vi.mock("@/lib/auth/bootstrap-admin", () => ({ promoteIfNoAdmins: async () => {} }));
vi.mock("@/lib/auth/emails", () => ({ sendAuthEmail: async () => {} }));
vi.mock("@/lib/ratelimit", () => ({
  checkLimitStrict: async (key: string, id: string) => {
    mem.checked.push(`${key}:${id}`);
    if (mem.upstashDown) return { success: false, unavailable: true, reset: 0, remaining: 0 };
    const k = `${key}:${id}`;
    const used = (mem.counters.get(k) ?? 0) + 1;
    mem.counters.set(k, used);
    return { success: used <= mem.limits[key], unavailable: false, reset: 0, remaining: Math.max(0, mem.limits[key] - used) };
  },
  resetLimit: async (key: string, id: string) => void mem.counters.delete(`${key}:${id}`),
}));

const server = await import("./server");
const { hashPassword } = await import("./password");

const EMAIL = "Mona@Example.com";
const PASSWORD = "a long enough password";
const key = (email: string) => createHash("sha256").update(email.trim().toLowerCase()).digest("hex");

/** Sign in through Better Auth; the error (status + body) or "ok". */
async function signIn(email: string, password: string): Promise<"ok" | { status: number; code?: string; message?: string }> {
  try {
    await server.getAuth().api.signInEmail({ body: { email, password } });
    return "ok";
  } catch (e) {
    const err = e as { statusCode: number; body?: { code?: string; message?: string } };
    return { status: err.statusCode, code: err.body?.code, message: err.body?.message };
  }
}

beforeAll(async () => {
  const now = new Date();
  mem.db.user.push({ id: "u-mona", email: EMAIL.toLowerCase(), name: "Mona", emailVerified: true, createdAt: now, updatedAt: now });
  mem.db.account.push({
    id: "a-mona",
    userId: "u-mona",
    accountId: "u-mona",
    providerId: "credential",
    password: await hashPassword(PASSWORD),
    createdAt: now,
    updatedAt: now,
  });
}, 60_000);

beforeEach(() => {
  mem.counters.clear();
  mem.checked.length = 0;
  mem.upstashDown = false;
  mem.limits.signInAccount = 10;
  mem.limits.signInAccountDay = 30;
  mem.db.session.length = 0;
});

const WRONG = { status: 401, code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" };

// Each sign-in runs a real scrypt check (~0.3 s), so these tests get more than 5 s.
describe("per-account limit on email + password sign-in", { timeout: 30_000 }, () => {
  it("the key is sha256 of the trimmed, lower-cased address (never the address)", () => {
    expect(server.passwordSignInKey("  Mona@Example.COM ")).toBe(key("mona@example.com"));
    expect(server.passwordSignInKey("mona@example.com")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the 11th try in 15 minutes is refused with the wrong-password answer, even with the right password", async () => {
    for (let i = 0; i < 10; i++) expect(await signIn(EMAIL, "wrong password!")).toEqual(WRONG);
    expect(await signIn(EMAIL, PASSWORD)).toEqual(WRONG);
    expect(mem.db.session).toHaveLength(0);
    // Case and spaces don't give an address a fresh budget.
    expect(await signIn(" mona@example.COM", PASSWORD)).not.toBe("ok");
  });

  it("an address with no account is counted and refused the same way (no account enumeration)", async () => {
    const ghost = "nobody@example.com";
    for (let i = 0; i < 3; i++) expect(await signIn(ghost, "wrong password!")).toEqual(WRONG);
    expect(mem.counters.get(`signInAccount:${key(ghost)}`)).toBe(3);
    expect(mem.counters.get(`signInAccountDay:${key(ghost)}`)).toBe(3);
    // Over the limit the existing account answers exactly like the missing one.
    mem.counters.set(`signInAccount:${key(ghost)}`, 10);
    mem.counters.set(`signInAccount:${key(EMAIL)}`, 10);
    expect(await signIn(EMAIL, PASSWORD)).toEqual(await signIn(ghost, PASSWORD));
  });

  it("tries refused by the 15-minute budget don't use up the day's", async () => {
    mem.counters.set(`signInAccount:${key(EMAIL)}`, 10);
    for (let i = 0; i < 3; i++) expect(await signIn(EMAIL, PASSWORD)).toEqual(WRONG);
    expect(mem.counters.has(`signInAccountDay:${key(EMAIL)}`)).toBe(false);
  });

  it("30 tries a day is the daily cap", async () => {
    mem.counters.set(`signInAccountDay:${key(EMAIL)}`, 30);
    expect(await signIn(EMAIL, PASSWORD)).toEqual(WRONG);
  });

  it("a successful sign-in resets both counters", async () => {
    for (let i = 0; i < 5; i++) await signIn(EMAIL, "wrong password!");
    expect(await signIn(EMAIL, PASSWORD)).toBe("ok");
    expect(mem.counters.has(`signInAccount:${key(EMAIL)}`)).toBe(false);
    expect(mem.counters.has(`signInAccountDay:${key(EMAIL)}`)).toBe(false);
  });

  it("fails closed: Upstash unreachable refuses the sign-in as busy (503), the same for every address", async () => {
    mem.upstashDown = true;
    const busy = await signIn(EMAIL, PASSWORD);
    expect(busy).toMatchObject({ status: 503, code: "SIGN_IN_BUSY" });
    expect(await signIn("nobody@example.com", PASSWORD)).toEqual(busy);
    expect(mem.db.session).toHaveLength(0);
  });

  it("a PIN sign-in (started server-side by pin-session) is not counted here: it has its own lockout", async () => {
    mem.limits.signInAccount = 0;
    const res = await server.runAsPinSignIn(async () => signIn(EMAIL, PASSWORD));
    expect(res).toBe("ok");
    expect(mem.checked).toEqual([]);
  });

  it("the limit error is exactly Better Auth's wrong-password error", () => {
    const e = server.invalidCredentialsError();
    expect(e.statusCode).toBe(401);
    expect(e.body).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
  });
});
