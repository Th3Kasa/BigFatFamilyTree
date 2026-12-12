import { beforeEach, describe, expect, it, vi } from "vitest";

// Password-reset and sign-in-link requests through the REAL Better Auth
// instance (src/lib/auth/server.ts) over its in-memory adapter: the account lookup
// and the Resend call run only after the response (Next's after()), so a known
// and an unknown address get the same reply after the same work.

const mem = vi.hoisted(() => ({
  db: { user: [], session: [], account: [], verification: [] } as Record<string, Array<Record<string, unknown>>>,
  /** Callbacks handed to after(), run by the test once "the response is sent". */
  deferred: [] as Array<() => Promise<void> | void>,
  afterUnavailable: false,
  sent: [] as Array<{ to: string; kind: string }>,
  sendFails: false,
  profiles: [] as Array<Record<string, unknown>>,
  users: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  after: (task: () => Promise<void> | void) => {
    if (mem.afterUnavailable) throw new Error("`after` was called outside a request scope.");
    mem.deferred.push(task);
  },
}));
vi.mock("@/lib/env", () => ({
  env: () => ({
    BETTER_AUTH_SECRET: "test-better-auth-secret-0123456789abcdef",
    BETTER_AUTH_URL: "http://localhost:3000",
    APP_HMAC_SECRET: "test-app-hmac-secret",
  }),
}));
vi.mock("drizzle-orm", async (orig) => ({
  ...(await orig<typeof import("drizzle-orm")>()),
  ...(await import("@/tests/stubs/fake-drizzle")).predicates,
}));
// passwordSignInAllowed reads profiles + user through withService.
vi.mock("@/lib/db/service", async () => {
  const { fakeTx } = await import("@/tests/stubs/fake-drizzle");
  return {
    serviceDbForAuth: () => ({}),
    withService: async (_a: string | null, fn: (tx: unknown) => Promise<unknown>) =>
      fn(fakeTx({ profiles: mem.profiles, user: mem.users })),
  };
});
vi.mock("better-auth/adapters/drizzle", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return { drizzleAdapter: () => memoryAdapter(mem.db) };
});
vi.mock("better-auth/next-js", () => ({ nextCookies: () => ({ id: "next-cookies" }) }));
vi.mock("@/lib/auth/bootstrap", () => ({ bootstrapAdminEmails: () => new Set<string>(), isBootstrapAdmin: () => false }));
vi.mock("@/lib/auth/bootstrap-admin", () => ({ promoteIfNoAdmins: async () => {} }));
vi.mock("@/lib/ratelimit", () => ({
  checkLimitStrict: async () => ({ success: true, unavailable: false, reset: 0, remaining: 9 }),
  resetLimit: async () => {},
}));
vi.mock("@/lib/auth/emails", () => ({
  sendAuthEmail: async (to: string, kind: string) => {
    if (mem.sendFails) throw new Error(`Resend refused the email for ${to} (HTTP 500)`);
    mem.sent.push({ to, kind });
  },
}));

const server = await import("./server");

const KNOWN = "mona@example.com";
const UNKNOWN = "nobody@example.com";

async function runDeferred() {
  const tasks = mem.deferred.splice(0);
  for (const t of tasks) await t();
}

beforeEach(() => {
  const now = new Date();
  for (const t of Object.values(mem.db)) t.length = 0;
  mem.db.user.push({ id: "11111111-1111-4111-8111-111111111111", email: KNOWN, name: "Mona", emailVerified: true, createdAt: now, updatedAt: now });
  mem.users.length = 0;
  mem.users.push({ id: "11111111-1111-4111-8111-111111111111", email: KNOWN });
  mem.profiles.length = 0;
  mem.profiles.push({ id: "11111111-1111-4111-8111-111111111111", login_method: "email", role: "admin", is_super_admin: false });
  mem.deferred.length = 0;
  mem.sent.length = 0;
  mem.sendFails = false;
  mem.afterUnavailable = false;
});

describe("password reset requests", () => {
  it("known and unknown addresses get the same reply; the lookup + send happen only after it", async () => {
    const known = await server.getAuth().api.requestPasswordReset({ body: { email: KNOWN, redirectTo: "/update-password" } });
    const unknown = await server.getAuth().api.requestPasswordReset({ body: { email: UNKNOWN, redirectTo: "/update-password" } });
    expect(known).toEqual(unknown);
    // Nothing was looked up or sent while the reply was being built.
    expect(mem.sent).toEqual([]);
    expect(mem.deferred).toHaveLength(1); // only the known account reaches sendResetPassword
    await runDeferred();
    expect(mem.sent).toEqual([{ to: KNOWN, kind: "reset-password" }]);
  });

  it("a PIN account gets no reset email (decided after the response)", async () => {
    mem.profiles[0].login_method = "pin";
    mem.profiles[0].role = "member";
    await server.getAuth().api.requestPasswordReset({ body: { email: KNOWN, redirectTo: "/update-password" } });
    await runDeferred();
    expect(mem.sent).toEqual([]);
  });
});

describe("sign-in link requests", () => {
  it("known and unknown addresses: same reply, and the account lookup runs only after it", async () => {
    const known = await server.getAuth().api.signInMagicLink({ body: { email: KNOWN }, headers: new Headers() });
    const unknown = await server.getAuth().api.signInMagicLink({ body: { email: UNKNOWN }, headers: new Headers() });
    expect(known).toEqual(unknown);
    expect(mem.sent).toEqual([]);
    // The same deferred work for both: whether the address exists is decided later.
    expect(mem.deferred).toHaveLength(2);
    await runDeferred();
    expect(mem.sent).toEqual([{ to: KNOWN, kind: "magic-link" }]);
  });

  it("a placeholder member address never gets a link", async () => {
    await server.getAuth().api.signInMagicLink({ body: { email: "m-1@members.bigfatfamilytree.com.au" }, headers: new Headers() });
    await runDeferred();
    expect(mem.sent).toEqual([]);
  });
});

describe("deferAuthEmail", () => {
  it("a failed send is logged without the address and never reaches the caller", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mem.sendFails = true;
    await server.getAuth().api.signInMagicLink({ body: { email: KNOWN }, headers: new Headers() });
    await expect(runDeferred()).resolves.toBeUndefined();
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("magic-link email failed");
    expect(logged).not.toContain(KNOWN);
    expect(logged).toContain("[address]");
    log.mockRestore();
  });

  it("outside a Next request (no after()) the task still runs, in the background", async () => {
    mem.afterUnavailable = true;
    let ran = false;
    server.deferAuthEmail("reset-password", async () => {
      ran = true;
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(ran).toBe(true);
  });

  it("withoutAddresses takes addresses out of a message", () => {
    expect(server.withoutAddresses('Failed query: select ... params: "Mona.X+1@Example.co.uk", 3')).toBe(
      'Failed query: select ... params: "[address]", 3',
    );
    expect(server.withoutAddresses("HTTP 500")).toBe("HTTP 500");
  });
});
