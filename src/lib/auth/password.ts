import "server-only";
import bcrypt from "bcryptjs";
import { hashPassword as scryptHash, verifyPassword as scryptVerify } from "better-auth/crypto";

// Password hashing for Better Auth (src/lib/auth/server.ts) and the PIN flows.
//
// New hashes are always Better Auth's default scrypt. Accounts imported from
// Supabase still carry bcrypt hashes ("$2a$10$..."); those are verified with
// bcryptjs and replaced with scrypt after the next successful sign-in, so the
// bcrypt hashes disappear on their own as members come back.

/** A bcrypt hash as Supabase (GoTrue) stored it: $2a$, $2b$, $2x$ or $2y$ plus a two-digit cost. */
export function isLegacyBcryptHash(hash: string | null | undefined): boolean {
  return typeof hash === "string" && /^\$2[abxy]?\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash);
}

/** Better Auth's default scrypt hash. */
export function hashPassword(password: string): Promise<string> {
  return scryptHash(password);
}

/**
 * Check a password against a stored hash of either kind. Never throws: a
 * malformed or empty hash is simply "no match".
 */
export async function verifyStoredPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  if (!hash || typeof password !== "string") return false;
  try {
    if (isLegacyBcryptHash(hash)) return await bcrypt.compare(password, hash);
    if (hash.startsWith("$2")) return false; // bcrypt-looking but malformed
    return await scryptVerify({ hash, password });
  } catch {
    return false;
  }
}
