// @vitest-environment node
// Google Drive OAuth: the redirect_uri sent to Google (connect) and back to it
// (callback, token exchange) comes from BETTER_AUTH_URL, never the request's
// URL or Host header.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const SITE = "https://family.example.org";

const m = vi.hoisted(() => ({
  viewer: { userId: "11111111-1111-4111-8111-111111111111", isAdmin: true } as { userId: string; isAdmin: boolean } | null,
  authUrl: vi.fn((redirectUri: string, state: string) => `https://accounts.google.test/o?redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`),
  completeConnection: vi.fn(async () => ({ email: null })),
}));

vi.mock("@/lib/env", () => ({ env: () => ({ BETTER_AUTH_URL: "https://family.example.org" }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => (m.viewer ? { id: m.viewer.userId } : null) }));
vi.mock("@/lib/data/read", () => ({ memberRead: async () => m.viewer }));
vi.mock("@/lib/timeline/viewer", () => ({ getViewer: async () => m.viewer }));
vi.mock("@/lib/drive/crypto", () => ({ BadKeyError: class BadKeyError extends Error {} }));
vi.mock("@/lib/drive/client", () => ({
  authUrl: m.authUrl,
  driveConfig: () => ({ clientId: "c", clientSecret: "s", key: "k" }),
  completeConnection: m.completeConnection,
  DriveError: class DriveError extends Error {
    status = 500;
    code = "unknown";
  },
}));

const connect = await import("./connect/route");
const callback = await import("./callback/route");

beforeEach(() => {
  vi.clearAllMocks();
  m.viewer = { userId: "11111111-1111-4111-8111-111111111111", isAdmin: true };
});

describe("Drive OAuth redirect_uri", () => {
  it("connect sends Google the configured site's callback, whatever Host the request claims", async () => {
    const req = new NextRequest("https://evil.test/api/drive/connect", {
      headers: { host: "evil.test", "x-forwarded-host": "evil.test" },
    });
    const res = await connect.GET(req);
    expect(m.authUrl).toHaveBeenCalledWith(`${SITE}/api/drive/callback`, expect.any(String));
    const location = res.headers.get("location") ?? "";
    expect(location).toContain(encodeURIComponent(`${SITE}/api/drive/callback`));
    expect(location).not.toContain("evil.test");
  });

  it("the callback exchanges the code with the same configured redirect_uri", async () => {
    const req = new NextRequest("https://evil.test/api/drive/callback?state=abc123&code=the-code", {
      headers: { host: "evil.test", cookie: "bfft_drive_state=abc123" },
    });
    await callback.GET(req);
    expect(m.completeConnection).toHaveBeenCalledWith("the-code", `${SITE}/api/drive/callback`, m.viewer!.userId);
  });

  it("a state mismatch never reaches the token exchange", async () => {
    const req = new NextRequest(`${SITE}/api/drive/callback?state=nope&code=the-code`, { headers: { cookie: "bfft_drive_state=abc123" } });
    await callback.GET(req);
    expect(m.completeConnection).not.toHaveBeenCalled();
  });
});
