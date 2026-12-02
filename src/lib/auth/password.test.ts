import { describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { hashPassword, isLegacyBcryptHash, verifyStoredPassword } from "./password";

describe("password hashing (Supabase bcrypt -> Better Auth scrypt)", () => {
  it("recognises the bcrypt hashes Supabase stored, and nothing else", () => {
    const h = bcrypt.hashSync("hunter22", 4);
    expect(isLegacyBcryptHash(h)).toBe(true);
    expect(isLegacyBcryptHash(h.replace("$2b$", "$2a$"))).toBe(true);
    expect(isLegacyBcryptHash("$2a$10$tooShort")).toBe(false);
    expect(isLegacyBcryptHash("abcd:ef01")).toBe(false);
    expect(isLegacyBcryptHash(null)).toBe(false);
    expect(isLegacyBcryptHash("")).toBe(false);
  });

  it("verifies a legacy bcrypt hash with bcryptjs", async () => {
    const h = bcrypt.hashSync("correct horse", 4);
    await expect(verifyStoredPassword({ hash: h, password: "correct horse" })).resolves.toBe(true);
    await expect(verifyStoredPassword({ hash: h, password: "wrong horse" })).resolves.toBe(false);
  });

  it("new hashes are scrypt (not bcrypt) and verify", async () => {
    const h = await hashPassword("a new password");
    expect(isLegacyBcryptHash(h)).toBe(false);
    await expect(verifyStoredPassword({ hash: h, password: "a new password" })).resolves.toBe(true);
    await expect(verifyStoredPassword({ hash: h, password: "another" })).resolves.toBe(false);
  });

  it("a malformed or empty hash never matches and never throws", async () => {
    await expect(verifyStoredPassword({ hash: "", password: "x" })).resolves.toBe(false);
    await expect(verifyStoredPassword({ hash: "$2a$10$broken", password: "x" })).resolves.toBe(false);
    await expect(verifyStoredPassword({ hash: "not-a-hash", password: "x" })).resolves.toBe(false);
  });
});
