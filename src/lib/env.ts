import "server-only";
import { z } from "zod";

// Server environment, validated once per process. Names only live here and in
// .env.example; values come from Vercel (or .env.local in development) and are
// never sent to the browser (nothing below is NEXT_PUBLIC_ except the site URL).

/** A postgres:// or postgresql:// connection string. */
const postgresUrl = z
  .string()
  .min(1)
  .refine((v) => /^postgres(ql)?:\/\/[^\s]+$/i.test(v), { message: "must be a postgres:// connection string" });

/** At least 32 characters: HMAC keys and the Better Auth secret. */
const strongSecret = z.string().min(32, { message: "must be at least 32 characters" });

export const envSchema = z.object({
  // ── database (Neon) ──────────────────────────────────────────────────────
  // Pooled, login role app_login (LOGIN NOINHERIT, member of the NOLOGIN roles
  // authenticated and anon only). Every query runs inside src/lib/db/client.ts
  // withUser()/withAnon(), which sets role authenticated (or anon) for that one
  // transaction; outside it the login role can read nothing.
  DATABASE_URL: postgresUrl,
  // Pooled, role app_service (BYPASSRLS; replaces Supabase's service_role).
  // Read only by src/lib/db/service.ts (server-only).
  DATABASE_URL_SERVICE: postgresUrl,
  // Direct (unpooled), role app_migrator. Used by drizzle-kit and ops scripts
  // only, never by the running app, so it is optional here.
  DATABASE_URL_MIGRATE: postgresUrl.optional(),

  // ── auth (Better Auth) ───────────────────────────────────────────────────
  BETTER_AUTH_SECRET: strongSecret,
  BETTER_AUTH_URL: z.string().url(),
  // Signs the approval cookie and the join ticket, and keys new PIN passwords.
  APP_HMAC_SECRET: strongSecret,
  // The old Supabase service-role key value. ONLY used to verify PIN passwords
  // derived before the migration; each one is re-derived with APP_HMAC_SECRET
  // on its next successful sign-in.
  PIN_PEPPER_LEGACY: z.string().min(1),
  BOOTSTRAP_ADMIN_CREDENTIALS: z.string().optional(),

  // ── files (Cloudflare R2, S3 API) ────────────────────────────────────────
  R2_ACCOUNT_ID: z.string().regex(/^[0-9a-f]{32}$/i, { message: "must be the 32-character Cloudflare account id" }),
  R2_ACCESS_KEY_ID: z.string().min(1),
  R2_SECRET_ACCESS_KEY: z.string().min(1),
  R2_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, { message: "must be a valid R2 bucket name" }),

  // ── rate limits ──────────────────────────────────────────────────────────
  UPSTASH_REDIS_REST_URL: z.string().url(),
  UPSTASH_REDIS_REST_TOKEN: z.string().min(1),

  // ── email (Resend) ───────────────────────────────────────────────────────
  // Required: sign-in links, password resets and invitations are sent with it.
  RESEND_API_KEY: z.string().min(1),

  // ── Google Drive (timeline photos), optional ─────────────────────────────
  // All three are needed to connect Drive; without them the timeline still
  // works for stories and video links, and photo posting says Drive isn't set up.
  // DRIVE_TOKEN_KEY: 32 random bytes, base64 (openssl rand -base64 32).
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  DRIVE_TOKEN_KEY: z.string().optional(),

  // The public site address (links in emails). Optional so a missing value in
  // one Vercel environment can't fail every request; email links fall back to
  // the production address.
  NEXT_PUBLIC_APP_URL: z.string().url().optional(),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    // Names only: a value is never echoed into the error.
    throw new Error("Invalid environment variables: " + Object.keys(parsed.error.flatten().fieldErrors).join(", "));
  }
  cached = parsed.data;
  return cached;
}
