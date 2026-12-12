import { beforeAll, describe, expect, it, vi } from "vitest";

// The CSP's connect-src must allow exactly the origin a real presigned upload
// URL (src/lib/storage/r2.ts presignPut) points at, or every browser upload breaks.

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const BUCKET = "bfft-media-test";

vi.mock("@/lib/env", () => ({
  env: () => ({
    R2_ACCOUNT_ID: ACCOUNT,
    R2_ACCESS_KEY_ID: "test-access-key",
    R2_SECRET_ACCESS_KEY: "test-secret-key",
    R2_BUCKET: BUCKET,
  }),
}));

// middleware.ts pulls in the Better Auth + Drizzle graph; load it once, off the
// 5 s test clock (a cold, busy machine can take longer than that).
let r2: typeof import("@/lib/storage/r2");
let mw: typeof import("@/middleware");
beforeAll(async () => {
  r2 = await import("@/lib/storage/r2");
  mw = await import("@/middleware");
}, 60_000);

describe("CSP and presigned R2 uploads", () => {
  it("the upload URL's origin is one of the CSP's R2 connect sources", async () => {
    const { presignPut } = r2;
    const { contentSecurityPolicy, r2ConnectSources } = mw;
    const url = await presignPut("photos", "abc/x.jpg", { contentType: "image/jpeg", contentLength: 1234 });
    const sources = r2ConnectSources(ACCOUNT, BUCKET);
    expect(sources).toContain(new URL(url).origin);
    const connect = /connect-src ([^;]*);/.exec(contentSecurityPolicy(false, sources))?.[1].split(" ") ?? [];
    expect(connect).toContain(new URL(url).origin);
    // Another account's bucket is not allowed.
    expect(connect).not.toContain(`https://${BUCKET}.ffffffffffffffffffffffffffffffff.r2.cloudflarestorage.com`);
  });
});
