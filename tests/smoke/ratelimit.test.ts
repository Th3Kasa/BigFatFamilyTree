import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/env", () => ({
  env: () => ({
    UPSTASH_REDIS_REST_URL: "https://fake.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "fake",
  }),
}));

describe("ratelimit module", () => {
  beforeEach(() => vi.resetModules());

  it("exposes named limiters", async () => {
    const mod = await import("@/lib/ratelimit");
    expect(mod.limiters.auth).toBeDefined();
    expect(mod.limiters.extraction).toBeDefined();
    expect(mod.limiters.upload).toBeDefined();
    expect(mod.limiters.generic).toBeDefined();
  });

  it("fails open when Upstash is unreachable", async () => {
    vi.doMock("@upstash/ratelimit", () => {
      class Ratelimit {
        static slidingWindow = () => ({});
        static fixedWindow = () => ({});
        limit = () => Promise.reject(new TypeError("fetch failed"));
      }
      return { Ratelimit };
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { checkLimit } = await import("@/lib/ratelimit");

    await expect(checkLimit("auth", "1.2.3.4")).resolves.toMatchObject({ success: true });
    expect(errSpy).toHaveBeenCalledOnce();
    // Only the message is logged, never the error object.
    expect(errSpy.mock.calls[0].slice(1)).toEqual(["fetch failed"]);

    errSpy.mockRestore();
    vi.doUnmock("@upstash/ratelimit");
  });

  it("logs 'unknown' (not the thrown value) when Upstash throws a non-Error", async () => {
    const secretish = { url: "https://fake.upstash.io", token: "fake" };
    vi.doMock("@upstash/ratelimit", () => {
      class Ratelimit {
        static slidingWindow = () => ({});
        static fixedWindow = () => ({});
        limit = () => Promise.reject(secretish);
        getRemaining = () => Promise.reject(secretish);
        resetUsedTokens = () => Promise.reject(secretish);
      }
      return { Ratelimit };
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const mod = await import("@/lib/ratelimit");

    await mod.checkLimit("auth", "1.2.3.4");
    await mod.checkLimitStrict("pinIp", "x");
    await mod.remainingStrict("pinIp", "x");
    await mod.refundLimit("upload", "x", 1);
    await mod.resetLimit("pinFail", "x");
    expect(errSpy).toHaveBeenCalledTimes(5);
    for (const call of errSpy.mock.calls) {
      expect(call.slice(1)).toEqual(["unknown"]);
      expect(call).not.toContain(secretish);
    }

    errSpy.mockRestore();
    vi.doUnmock("@upstash/ratelimit");
  });
});
