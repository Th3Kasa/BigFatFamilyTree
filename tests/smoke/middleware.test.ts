import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isPublicPath } from "@/middleware";

describe("middleware path classification", () => {
  it("classifies /login as public", () => expect(isPublicPath("/login")).toBe(true));
  it("classifies Better Auth's endpoints as public", () =>
    expect(isPublicPath("/api/auth/sign-in/email")).toBe(true));
  it("the old Supabase callback is gone (no longer public)", () =>
    expect(isPublicPath("/auth/callback")).toBe(false));
  it("classifies / as public (landing page)", () => expect(isPublicPath("/")).toBe(true));
  it("classifies /transcripts as protected", () =>
    expect(isPublicPath("/transcripts")).toBe(false));
  it("classifies /admin/users as protected", () =>
    expect(isPublicPath("/admin/users")).toBe(false));
  it("classifies static asset paths as public", () =>
    expect(isPublicPath("/_next/static/foo.js")).toBe(true));
});

describe("middleware: credential endpoints and CSP", () => {
  it("rate limits Better Auth's credential and email endpoints, not session reads or sign-out", async () => {
    const { isCredentialEndpoint } = await import("@/middleware");
    expect(isCredentialEndpoint("/api/auth/sign-in/email", "POST")).toBe(true);
    expect(isCredentialEndpoint("/api/auth/sign-in/magic-link", "POST")).toBe(true);
    expect(isCredentialEndpoint("/api/auth/request-password-reset", "POST")).toBe(true);
    expect(isCredentialEndpoint("/api/auth/reset-password", "POST")).toBe(true);
    expect(isCredentialEndpoint("/api/auth/magic-link/verify", "GET")).toBe(true);
    expect(isCredentialEndpoint("/api/auth/reset-password/abc", "GET")).toBe(true);
    expect(isCredentialEndpoint("/api/auth/get-session", "GET")).toBe(false);
    expect(isCredentialEndpoint("/api/auth/sign-out", "POST")).toBe(false);
    expect(isCredentialEndpoint("/login", "POST")).toBe(false);
  });

  it("email + password sign-in draws from its own, tighter per-IP budget (10 a minute)", async () => {
    const { credentialLimiterFor } = await import("@/middleware");
    expect(credentialLimiterFor("/api/auth/sign-in/email")).toBe("authSignIn");
    expect(credentialLimiterFor("/api/auth/sign-in/email/")).toBe("authSignIn");
    expect(credentialLimiterFor("/api/auth/sign-in/magic-link")).toBe("auth");
    expect(credentialLimiterFor("/api/auth/request-password-reset")).toBe("auth");
    const rl = readFileSync(path.join(process.cwd(), "src/lib/ratelimit/index.ts"), "utf8");
    expect(rl).toMatch(/authSignIn: new Ratelimit\(\{ redis, limiter: Ratelimit\.slidingWindow\(10, "1 m"\)/);
    expect(rl).toMatch(/signInAccount: new Ratelimit\(\{ redis, limiter: Ratelimit\.slidingWindow\(10, "15 m"\)/);
    expect(rl).toMatch(/signInAccountDay: new Ratelimit\(\{ redis, limiter: Ratelimit\.slidingWindow\(30, "24 h"\)/);
  });

  it("CSP lets the browser reach this account's R2 bucket for uploads, no wildcard, nothing of Supabase", async () => {
    const { contentSecurityPolicy, r2ConnectSources } = await import("@/middleware");
    const sources = r2ConnectSources("0123456789ABCDEF0123456789abcdef", "bfft-media");
    expect(sources).toEqual([
      "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
      "https://bfft-media.0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
    ]);
    const csp = contentSecurityPolicy(false, sources);
    expect(csp).toContain(
      "connect-src 'self' https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com https://bfft-media.0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com;",
    );
    expect(csp).not.toContain("*.r2.cloudflarestorage.com");
    expect(csp).not.toMatch(/connect-src[^;]*\*/);
    expect(csp).not.toMatch(/supabase/i);
    expect(csp).not.toContain("unsafe-eval");
    expect(contentSecurityPolicy(true, sources)).toContain("'unsafe-eval'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("CSP: a missing or malformed account id gives no R2 origin (uploads fail closed, never a wildcard)", async () => {
    const { contentSecurityPolicy, r2ConnectSources } = await import("@/middleware");
    expect(r2ConnectSources(undefined, "bfft-media")).toEqual([]);
    expect(r2ConnectSources("*", "bfft-media")).toEqual([]);
    expect(r2ConnectSources("evil.example.com/0123456789abcdef0123456789abcdef", "b")).toEqual([]);
    expect(r2ConnectSources("0123456789abcdef0123456789abcdef", "*")).toEqual([
      "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
    ]);
    expect(contentSecurityPolicy(false, [])).toContain("connect-src 'self';");
  });
});
