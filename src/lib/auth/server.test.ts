import { describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  authMethodFor,
  rehashLegacyCredential,
  runAsPinSignIn,
  SESSION_COOKIE_CACHE_SECONDS,
  trustedOriginsFrom,
  type CredentialStore,
} from "./server";
import { hashPassword, isLegacyBcryptHash, verifyStoredPassword } from "./password";

function store(initial: string | null): CredentialStore & { hash: string | null; writes: number } {
  const s = {
    hash: initial,
    writes: 0,
    async findCredentialAccount() {
      return s.hash === null ? null : { password: s.hash };
    },
    async updatePassword(_userId: string, hash: string) {
      s.writes++;
      s.hash = hash;
    },
  };
  return s;
}

describe("legacy bcrypt credentials are rehashed after a successful sign-in", () => {
  it("bcrypt -> scrypt of the same password", async () => {
    const s = store(bcrypt.hashSync("correct horse battery", 4));
    expect(await rehashLegacyCredential(s, "u1", "correct horse battery")).toBe(true);
    expect(isLegacyBcryptHash(s.hash)).toBe(false);
    expect(await verifyStoredPassword({ hash: s.hash!, password: "correct horse battery" })).toBe(true);
  });

  it("already scrypt, or no credential: nothing is written", async () => {
    const current = store(await hashPassword("a password"));
    expect(await rehashLegacyCredential(current, "u1", "a password")).toBe(false);
    expect(current.writes).toBe(0);
    const none = store(null);
    expect(await rehashLegacyCredential(none, "u1", "a password")).toBe(false);
    expect(none.writes).toBe(0);
  });
});

describe("session auth method (replaces the JWT amr claim)", () => {
  it("email sign-in is password, or pin when pin-session started it; magic links are magic_link", () => {
    expect(authMethodFor("/sign-in/email", false)).toBe("password");
    expect(authMethodFor("/sign-in/email", true)).toBe("pin");
    expect(authMethodFor("/magic-link/verify", false)).toBe("magic_link");
    expect(authMethodFor("/reset-password", false)).toBeNull();
    expect(authMethodFor(undefined, true)).toBeNull();
  });

  it("runAsPinSignIn passes the result through", async () => {
    await expect(runAsPinSignIn(async () => 42)).resolves.toBe(42);
  });
});

describe("trusted origins", () => {
  it("keeps only http(s) origins, de-duplicated, never a wildcard", () => {
    expect(
      trustedOriginsFrom("https://www.bigfatfamilytree.com.au/", "https://www.bigfatfamilytree.com.au/x", "javascript:alert(1)", "", null, undefined, "not a url"),
    ).toEqual(["https://www.bigfatfamilytree.com.au"]);
    expect(trustedOriginsFrom("http://localhost:3000", "https://staging.example.com")).toEqual([
      "http://localhost:3000",
      "https://staging.example.com",
    ]);
    expect(trustedOriginsFrom("*")).toEqual([]);
  });
});

describe("session cookie cache", () => {
  it("the middleware trusts the signed cookie cache for 60 seconds at most", () => {
    expect(SESSION_COOKIE_CACHE_SECONDS).toBe(60);
    const code = readFileSync(path.join(process.cwd(), "src/lib/auth/server.ts"), "utf8");
    expect(code).toContain('cookieCache: { enabled: true, maxAge: SESSION_COOKIE_CACHE_SECONDS, strategy: "compact" }');
    // Server code never answers from the cache.
    expect(readFileSync(path.join(process.cwd(), "src/lib/auth/session.ts"), "utf8")).toContain("disableCookieCache: true");
  });
});
