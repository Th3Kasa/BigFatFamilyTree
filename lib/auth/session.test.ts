import { beforeEach, describe, expect, it, vi } from "vitest";

// getSessionUser / getCurrentSession / requireUser over a stubbed Better Auth.

type Found = {
  user: { id: string; email: string; name: string };
  session: { id: string; createdAt: string | Date; expiresAt: string | Date; authMethod?: unknown };
} | null;

const state: { result: Found; throws: boolean; calls: Array<{ query?: unknown }> } = { result: null, throws: false, calls: [] };

vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <F,>(fn: F) => fn }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ cookie: "bfft.session_token=abc" }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  },
}));
vi.mock("@/lib/db/client", () => ({ withUser: async () => [] }));
vi.mock("@/lib/auth/server", () => ({
  getAuth: () => ({
    api: {
      getSession: async (args: { query?: unknown }) => {
        state.calls.push({ query: args.query });
        if (state.throws) throw new Error("database unreachable");
        return state.result;
      },
    },
  }),
}));

const session = await import("./session");

const signedIn: Found = {
  user: { id: "u1", email: "mona@example.com", name: "Mona" },
  session: { id: "s1", createdAt: "2026-12-01T10:00:00.000Z", expiresAt: "2026-12-31T10:00:00.000Z", authMethod: "magic_link" },
};

async function redirectOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { to: string }).to;
  }
  throw new Error("expected a redirect");
}

beforeEach(() => {
  state.result = null;
  state.throws = false;
  state.calls.length = 0;
});

describe("getSessionUser / getCurrentSession", () => {
  it("returns id + email for a verified session, checked against the database (no cookie cache)", async () => {
    state.result = signedIn;
    expect(await session.getSessionUser()).toEqual({ id: "u1", email: "mona@example.com" });
    expect(state.calls[0].query).toEqual({ disableCookieCache: true });
  });

  it("exposes when and how the session started", async () => {
    state.result = signedIn;
    const current = await session.getCurrentSession();
    expect(current?.session.createdAt).toBeInstanceOf(Date);
    expect(current?.session.createdAt.toISOString()).toBe("2026-12-01T10:00:00.000Z");
    expect(current?.session.authMethod).toBe("magic_link");
  });

  it("an unknown auth method reads as null, never as a guess", async () => {
    state.result = { ...signedIn!, session: { ...signedIn!.session, authMethod: 7 } };
    expect((await session.getCurrentSession())?.session.authMethod).toBeNull();
  });

  it("signed out, or a failed lookup, is null (never a crash)", async () => {
    expect(await session.getSessionUser()).toBeNull();
    state.throws = true;
    expect(await session.getSessionUser()).toBeNull();
  });
});

describe("requireUser", () => {
  it("returns the user when signed in", async () => {
    state.result = signedIn;
    await expect(session.requireUser("/people")).resolves.toEqual({ id: "u1", email: "mona@example.com" });
  });

  it("sends a signed-out visitor to /login, keeping a same-site next path", async () => {
    expect(await redirectOf(session.requireUser())).toBe("/login");
    expect(await redirectOf(session.requireUser("/person/abc?tab=photos"))).toBe(`/login?next=${encodeURIComponent("/person/abc?tab=photos")}`);
  });

  it("never carries an off-site next", async () => {
    expect(await redirectOf(session.requireUser("//evil.example.com"))).toBe("/login");
    expect(await redirectOf(session.requireUser("https://evil.example.com/x"))).toBe("/login");
  });
});
