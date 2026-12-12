// uuid checks for values that reach SQL as the acting user. Pure.
//
// Postgres accepts any hex uuid (Supabase ids are v4, the placeholder DUMMY_ID
// in src/lib/auth/pin-session.ts is all zeros), so this is a shape check, not an
// RFC-variant check.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** The lower-cased uuid, or a thrown error naming the caller (never the value). */
export function requireUuid(value: unknown, where: string): string {
  if (!isUuid(value)) throw new Error(`${where}: expected a uuid`);
  return value.toLowerCase();
}
