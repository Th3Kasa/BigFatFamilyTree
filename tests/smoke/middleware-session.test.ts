// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { APPROVAL_COOKIE, signApproval, verifyApproval } from "@/lib/auth/gate";

// The middleware's session + approval-cookie path end to end, with Better Auth
// and the database stubbed. The approval cookie is signed with APP_HMAC_SECRET.

const SECRET = "app-hmac-secret-for-tests";
const UID = "11111111-1111-4111-8111-111111111111";

const state = {
  userId: null as string | null,
  refreshCookie: null as string | null,
  row: { role: "editor", approved_at: "2026-01-01T00:00:00.000Z" } as { role: string; approved_at: string | null } | null,
  dbDown: false,
  sessionLookups: 0,
  dbReads: 0,
};

vi.mock("@/lib/env", () => ({ env: () => ({ APP_HMAC_SECRET: SECRET }) }));
vi.mock("@/lib/ratelimit", () => ({
  checkLimit: async () => ({ success: true }),
  checkLimitStrict: async () => ({ success: true, unavailable: false }),
}));
vi.mock("better-auth/cookies", () => ({
  getSessionCookie: (req: NextRequest) => req.cookies.get("bfft.session_token")?.value ?? null,
}));
vi.mock("@/lib/auth/server", () => ({
  AUTH_COOKIE_PREFIX: "bfft",
  getAuth: () => ({
    api: {
      getSession: async () => {
        state.sessionLookups++;
        const headers = new Headers();
        if (state.refreshCookie) headers.append("set-cookie", state.refreshCookie);
        return { headers, response: state.userId ? { user: { id: state.userId } } : null };
      },
    },
  }),
}));
vi.mock("@/lib/db/client", () => ({
  withUser: async () => {
    state.dbReads++;
    if (state.dbDown) throw new Error("db down");
    return state.row ? [state.row] : [];
  },
}));

const { middleware } = await import("@/middleware");

function request(path: string, cookies: Record<string, string> = {}) {
  const cookie = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return new NextRequest(`https://www.example.test${path}`, { headers: cookie ? { cookie } : {} });
}

const signedIn = (extra: Record<string, string> = {}) => ({ "bfft.session_token": "tok", ...extra });

beforeEach(() => {
  state.userId = UID;
  state.refreshCookie = null;
  state.row = { role: "editor", approved_at: "2026-01-01T00:00:00.000Z" };
  state.dbDown = false;
  state.sessionLookups = 0;
  state.dbReads = 0;
});

describe("middleware session", () => {
  it("no session cookie: no session lookup at all, and app routes go to /login?next=", async () => {
    const res = await middleware(request("/people"));
    expect(state.sessionLookups).toBe(0);
    expect(res.status).toBe(307);
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/login");
    expect(to.searchParams.get("next")).toBe("/people");
  });

  it("a cookie whose session is gone reads as signed out", async () => {
    state.userId = null;
    const res = await middleware(request("/people", signedIn()));
    expect(state.sessionLookups).toBe(1);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
  });

  it("forwards Better Auth's refreshed session cookie, alongside the approval cookie", async () => {
    state.refreshCookie = "bfft.session_token=new; Path=/; HttpOnly; SameSite=Lax";
    const res = await middleware(request("/people", signedIn()));
    const set = res.headers.getSetCookie();
    expect(set.some((c) => c.startsWith("bfft.session_token=new"))).toBe(true);
    expect(set.some((c) => c.startsWith(`${APPROVAL_COOKIE}=`))).toBe(true);
  });

  it("keeps the refreshed session cookie on the /welcome redirect too", async () => {
    state.refreshCookie = "bfft.session_token=new; Path=/; HttpOnly; SameSite=Lax";
    state.row = { role: "editor", approved_at: null };
    const res = await middleware(request("/people", signedIn({ [APPROVAL_COOKIE]: "stale" })));
    const set = res.headers.getSetCookie();
    expect(set.some((c) => c.startsWith("bfft.session_token=new"))).toBe(true);
    expect(set.some((c) => c.startsWith(`${APPROVAL_COOKIE}=;`))).toBe(true);
  });
});

describe("approval cookie (APP_HMAC_SECRET)", () => {
  it("an approved member without the cookie: one read of their profile, then a signed cookie", async () => {
    const res = await middleware(request("/people", signedIn()));
    expect(res.status).toBe(200);
    expect(state.dbReads).toBe(1);
    const cookie = res.cookies.get(APPROVAL_COOKIE);
    expect(cookie?.value).toBeTruthy();
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
    expect(await verifyApproval(cookie!.value, UID, SECRET)).toBe(true);
    expect(await verifyApproval(cookie!.value, UID, "some-other-secret")).toBe(false);
    expect(await verifyApproval(cookie!.value, "22222222-2222-4222-8222-222222222222", SECRET)).toBe(false);
  });

  it("a valid cookie means zero database reads", async () => {
    const res = await middleware(request("/people", signedIn({ [APPROVAL_COOKIE]: await signApproval(UID, SECRET) })));
    expect(res.status).toBe(200);
    expect(state.dbReads).toBe(0);
  });

  it("a cookie signed with another key (e.g. the old one) is ignored and the profile re-read", async () => {
    const res = await middleware(request("/people", signedIn({ [APPROVAL_COOKIE]: await signApproval(UID, "old-key") })));
    expect(state.dbReads).toBe(1);
    expect(await verifyApproval(res.cookies.get(APPROVAL_COOKIE)!.value, UID, SECRET)).toBe(true);
  });

  it("someone else's cookie does not carry over", async () => {
    const other = await signApproval("22222222-2222-4222-8222-222222222222", SECRET);
    await middleware(request("/people", signedIn({ [APPROVAL_COOKIE]: other })));
    expect(state.dbReads).toBe(1);
  });

  it("not approved: sent to /welcome and the cookie is cleared", async () => {
    state.row = { role: "editor", approved_at: null };
    const res = await middleware(request("/people", signedIn({ [APPROVAL_COOKIE]: "stale" })));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/welcome");
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${APPROVAL_COOKIE}=;`))).toBe(true);
  });

  it("a failed lookup fails open for routing (RLS still guards the data) and caches nothing", async () => {
    state.dbDown = true;
    const res = await middleware(request("/people", signedIn()));
    expect(res.status).toBe(200);
    expect(res.cookies.get(APPROVAL_COOKIE)).toBeUndefined();
  });
});
