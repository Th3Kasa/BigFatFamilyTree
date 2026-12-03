import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { after } from "next/server";
import { magicLink } from "better-auth/plugins/magic-link";
import { eq } from "drizzle-orm";
import { env } from "@/lib/env";
import { serviceDbForAuth, withService } from "@/lib/db/service";
import { account, profiles, session, user, verification } from "@/lib/db/schema";
import { hashPassword, isLegacyBcryptHash, verifyStoredPassword } from "@/lib/auth/password";
import { sendAuthEmail } from "@/lib/auth/emails";
import { isPlaceholderEmail, updatePasswordRedirect } from "@/lib/auth/pin-setup";
import { bootstrapAdminEmails, isBootstrapAdmin } from "@/lib/auth/bootstrap";
import { promoteIfNoAdmins } from "@/lib/auth/bootstrap-admin";
import { checkLimitStrict, resetLimit } from "@/lib/ratelimit";

// Better Auth: the one place sessions are created and checked.
//
//  * Its four tables (user, session, account, verification) are reached only
//    through app_service (lib/db/service.ts serviceDbForAuth); the member roles
//    have no privileges on them.
//  * Sessions live in the database, 30 days, extended once a day while used;
//    the cookie is httpOnly, SameSite=Lax and Secure in production. A signed
//    60-second cookie cache spares the middleware a query per request, so a
//    revoked session (sign-out elsewhere, a new PIN or password) can still be
//    ROUTED as signed in for at most a minute; server code that decides
//    anything reads the database every time (lib/auth/session.ts,
//    disableCookieCache), so it never acts on a revoked session.
//  * Passwords: new hashes are scrypt; bcrypt hashes imported from Supabase are
//    verified with bcryptjs and rehashed to scrypt after a successful sign-in.
//  * Public sign-up is off: accounts are made only by the family-PIN join, an
//    admin invitation or the first-admin bootstrap, all server-side.
//  * Better Auth's own rate limiter is off: the Upstash limits in lib/ratelimit
//    (middleware + PIN flows + the per-account sign-in limit below) stay the
//    single source of truth.

/** Cookie names start with this (bfft.session_token; __Secure- in production). */
export const AUTH_COOKIE_PREFIX = "bfft";

/** 30 days. */
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
/** A session in use is extended at most once a day. */
export const SESSION_UPDATE_AGE_SECONDS = 60 * 60 * 24;
/** How long the middleware may trust the signed session cookie cache without a database read. */
export const SESSION_COOKIE_CACHE_SECONDS = 60;
/** Sign-in links and password-reset links: one hour (the old Supabase emails said so). */
export const EMAIL_LINK_TTL_SECONDS = 60 * 60;

export type AuthMethod = "password" | "pin" | "magic_link";

// Set only by lib/auth/pin-session.ts around its own server-side sign-in, so a
// session can be marked "pin". Nothing a browser sends can set it.
const pinSignIn = new AsyncLocalStorage<true>();

/** Run a server-side email+password sign-in that is really a PIN sign-in. */
export function runAsPinSignIn<T>(fn: () => Promise<T>): Promise<T> {
  return pinSignIn.run(true, fn);
}

/**
 * How a session was started, recorded in session.auth_method (it replaces the
 * JWT `amr` claim Supabase had). Only "magic_link" counts as an email-link
 * sign-in (lib/auth/pin-setup.ts hasRecentEmailLinkSignIn).
 */
export function authMethodFor(path: string | undefined, isPin: boolean): AuthMethod | null {
  if (path === "/sign-in/email") return isPin ? "pin" : "password";
  if (path === "/magic-link/verify") return "magic_link";
  return null;
}

/** The origins Better Auth accepts callback URLs and requests from. */
export function trustedOriginsFrom(...urls: Array<string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const raw of urls) {
    const v = raw?.trim();
    if (!v) continue;
    try {
      const u = new URL(v);
      if (u.protocol === "https:" || u.protocol === "http:") out.add(u.origin);
    } catch {
      /* not a URL: ignored */
    }
  }
  return [...out];
}

/**
 * May this account sign in with (and set) an email password? Not a PIN account:
 * its password is derived from its PIN, and a new email password would silently
 * replace it. Admins with a real email are the exception (they never sign in by
 * PIN). Unknown accounts and read failures answer false.
 */
export async function passwordSignInAllowed(userId: string): Promise<boolean> {
  try {
    const row = await withService(null, async (tx) => {
      const [p] = await tx
        .select({ loginMethod: profiles.login_method, role: profiles.role, isSuperAdmin: profiles.is_super_admin })
        .from(profiles)
        .where(eq(profiles.id, userId))
        .limit(1);
      const [u] = await tx.select({ email: user.email }).from(user).where(eq(user.id, userId)).limit(1);
      return p && u ? { ...p, email: u.email } : null;
    });
    if (!row) return false;
    const isAdmin = row.role === "admin" || row.isSuperAdmin;
    return updatePasswordRedirect({ login: row.loginMethod }, { email: row.email, isAdmin }) === null;
  } catch (e) {
    console.error("[auth] could not read the account kind:", e instanceof Error ? e.message : e);
    return false;
  }
}

// ── account emails, sent after the response ──────────────────────────────────

/** An error message with anything shaped like an email address taken out. */
export function withoutAddresses(message: string): string {
  return message.replace(/[^\s@"'<>(),;:]+@[^\s@"'<>(),;:]+/g, "[address]");
}

/**
 * Run the lookup + send of a sign-in link or reset email AFTER the response is
 * sent (Next's after()), so the reply takes the same time whether or not the
 * address has an account. A failure is logged without the address. Outside a
 * Next request (scripts) the task simply runs in the background.
 */
export function deferAuthEmail(kind: "reset-password" | "magic-link", task: () => Promise<void>): void {
  const run = async () => {
    try {
      await task();
    } catch (err) {
      console.error(`[auth] ${kind} email failed:`, withoutAddresses(err instanceof Error ? err.message : "unknown error"));
    }
  };
  try {
    after(run);
  } catch {
    void run();
  }
}

// ── per-account limit on email + password sign-in ─────────────────────────────

/**
 * The per-account counter key: sha256 of the trimmed, lower-cased address, so
 * Redis never holds the address itself.
 */
export function passwordSignInKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/** Exactly what Better Auth answers for a wrong password (401, same code and message). */
export function invalidCredentialsError(): APIError {
  return new APIError("UNAUTHORIZED", { message: "Invalid email or password", code: "INVALID_EMAIL_OR_PASSWORD" });
}

/**
 * Take one try from this address's budgets (10 per 15 minutes, 30 per day)
 * BEFORE the password is checked. Over the limit the answer is the wrong-password
 * error itself, and addresses with no account are counted the same way, so the
 * limit never tells anyone whether an account exists. Fails closed: with
 * Upstash unreachable the attempt is refused as "busy" (503).
 */
export async function limitPasswordSignIn(email: unknown): Promise<void> {
  // Not a string: Better Auth's own body validation rejects the request.
  if (typeof email !== "string") return;
  const key = passwordSignInKey(email);
  const busy = () =>
    new APIError("SERVICE_UNAVAILABLE", { message: "Sign-in is busy. Please try again shortly.", code: "SIGN_IN_BUSY" });
  // The day's budget is taken only by tries the 15-minute budget let through
  // (as for PIN lockouts), so a burst can't use up a whole day at once.
  const short = await checkLimitStrict("signInAccount", key);
  if (short.unavailable) throw busy();
  if (!short.success) throw invalidCredentialsError();
  const day = await checkLimitStrict("signInAccountDay", key);
  if (day.unavailable) throw busy();
  if (!day.success) throw invalidCredentialsError();
}

/** A successful sign-in clears that address's failed tries. Best effort. */
export async function clearPasswordSignInLimit(email: unknown): Promise<void> {
  if (typeof email !== "string") return;
  const key = passwordSignInKey(email);
  await Promise.all([resetLimit("signInAccount", key), resetLimit("signInAccountDay", key)]);
}

/** The two credential calls the rehash needs (Better Auth's internal adapter has both). */
export type CredentialStore = {
  findCredentialAccount(userId: string): Promise<{ password?: string | null } | null>;
  updatePassword(userId: string, hash: string): Promise<unknown>;
};

/**
 * After a successful email + password sign-in: if the stored hash is still
 * Supabase's bcrypt, replace it with scrypt of the same password. Returns
 * whether it rewrote anything. Only called once the password was verified.
 */
export async function rehashLegacyCredential(store: CredentialStore, userId: string, password: string): Promise<boolean> {
  const credential = await store.findCredentialAccount(userId);
  if (!credential?.password || !isLegacyBcryptHash(credential.password)) return false;
  await store.updatePassword(userId, await hashPassword(password));
  return true;
}

function createAuth() {
  const e = env();
  const isProduction = process.env.NODE_ENV === "production";

  return betterAuth({
    appName: "BigFatFamilyTree",
    secret: e.BETTER_AUTH_SECRET,
    baseURL: e.BETTER_AUTH_URL,
    basePath: "/api/auth",
    trustedOrigins: trustedOriginsFrom(e.BETTER_AUTH_URL, e.NEXT_PUBLIC_APP_URL),
    database: drizzleAdapter(serviceDbForAuth(), {
      provider: "pg",
      schema: { user, session, account, verification },
    }),
    // Only what the app uses; everything else Better Auth offers stays shut.
    disabledPaths: [
      "/sign-up/email",
      "/change-email",
      "/change-password",
      "/set-password",
      "/update-user",
      "/delete-user",
      "/send-verification-email",
      "/verify-email",
      "/list-accounts",
      "/link-social",
      "/unlink-account",
      "/sign-in/social",
    ],
    rateLimit: { enabled: false },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: false,
      autoSignIn: false,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: EMAIL_LINK_TTL_SECONDS,
      revokeSessionsOnPasswordReset: true,
      password: {
        hash: hashPassword,
        verify: verifyStoredPassword,
      },
      async sendResetPassword({ user: target, url }) {
        // After the response: the reply never waits on this lookup or on Resend.
        deferAuthEmail("reset-password", async () => {
          // Placeholder addresses can't receive mail, and a PIN account's password
          // must never be replaced by an email one: no email (the reply is the same).
          if (isPlaceholderEmail(target.email)) return;
          if (!(await passwordSignInAllowed(target.id))) return;
          await sendAuthEmail(target.email, "reset-password", url);
        });
      },
    },
    session: {
      expiresIn: SESSION_TTL_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      cookieCache: { enabled: true, maxAge: SESSION_COOKIE_CACHE_SECONDS, strategy: "compact" },
      additionalFields: {
        authMethod: { type: "string", required: false, input: false },
      },
    },
    advanced: {
      cookiePrefix: AUTH_COOKIE_PREFIX,
      useSecureCookies: isProduction,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure: isProduction, path: "/" },
      database: { generateId: () => crypto.randomUUID() },
      ipAddress: { ipAddressHeaders: ["x-forwarded-for", "x-real-ip"] },
    },
    databaseHooks: {
      session: {
        create: {
          async before(newSession, ctx) {
            return { data: { ...newSession, authMethod: authMethodFor(ctx?.path, pinSignIn.getStore() === true) } };
          },
          async after(created, ctx) {
            // First run only: a bootstrap email becomes admin on its first
            // sign-in while there are ZERO admins (whatever the sign-in method).
            if (bootstrapAdminEmails().size === 0) return;
            try {
              const internal = ctx?.context.internalAdapter ?? (await getAuth().$context).internalAdapter;
              const owner = await internal.findUserById(created.userId);
              if (owner && isBootstrapAdmin(owner.email)) await promoteIfNoAdmins(owner.id);
            } catch (err) {
              console.error("[bootstrap admin] failed:", err instanceof Error ? err.message : err);
            }
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/sign-in/email") {
          // A PIN sign-in reaches here only after pin-session checked the PIN
          // under its own per-account lockout; browsers can't mark a request so.
          if (pinSignIn.getStore() === true) return;
          await limitPasswordSignIn((ctx.body as { email?: unknown } | undefined)?.email);
          return;
        }
        if (ctx.path !== "/reset-password") return;
        // Defence in depth for the rule sendResetPassword already applies: a
        // reset or invitation token can never put an email password on a PIN account.
        const body = (ctx.body ?? {}) as { token?: unknown };
        const query = (ctx.query ?? {}) as { token?: unknown };
        const token = typeof body.token === "string" ? body.token : typeof query.token === "string" ? query.token : null;
        if (!token) return;
        const found = await ctx.context.internalAdapter.findVerificationValue(`reset-password:${token}`);
        if (!found || found.expiresAt < new Date()) return; // Better Auth answers INVALID_TOKEN itself
        if (!(await passwordSignInAllowed(found.value))) {
          throw new APIError("BAD_REQUEST", {
            code: "PIN_ACCOUNT",
            message: "This account signs in with a PIN.",
          });
        }
        // A valid emailed token proves the address: an invitation counts as
        // accepted (admins see "confirmed"). Best effort.
        try {
          await ctx.context.internalAdapter.updateUser(found.value, { emailVerified: true });
        } catch (err) {
          console.error("[auth] could not mark the email confirmed:", err instanceof Error ? err.message : err);
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-in/email") return;
        const signedIn = ctx.context.newSession?.user.id;
        const body = ctx.body as { email?: unknown; password?: unknown } | undefined;
        const password = body?.password;
        if (!signedIn || typeof password !== "string") return;
        if (pinSignIn.getStore() !== true) await clearPasswordSignInLimit(body?.email);
        // First sign-in since the move from Supabase: replace the bcrypt hash.
        // Best effort; the sign-in itself has already succeeded.
        try {
          await rehashLegacyCredential(ctx.context.internalAdapter, signedIn, password);
        } catch (err) {
          console.error("[auth] bcrypt rehash failed:", err instanceof Error ? err.message : err);
        }
      }),
    },
    plugins: [
      magicLink({
        expiresIn: EMAIL_LINK_TTL_SECONDS,
        disableSignUp: true,
        storeToken: "hashed",
        async sendMagicLink({ email, url }, ctx) {
          // Only existing accounts with a real address get a link. The lookup
          // and the send run after the response, so the reply is the same, in
          // content and in time, whether or not the address has an account.
          deferAuthEmail("magic-link", async () => {
            if (isPlaceholderEmail(email)) return;
            const internal = ctx?.context.internalAdapter ?? (await getAuth().$context).internalAdapter;
            const found = await internal.findUserByEmail(email.toLowerCase());
            if (!found) return;
            await sendAuthEmail(found.user.email, "magic-link", url);
          });
        },
      }),
      // Must be last: lets server actions that call auth.api set the session cookie.
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

let instance: Auth | null = null;

/** The Better Auth instance (built on first use, so a build never needs the secrets). */
export function getAuth(): Auth {
  instance ??= createAuth();
  return instance;
}

/** Better Auth's internals (password hashing, adapter): server-side account work only. */
export async function authContext() {
  return getAuth().$context;
}

/** The same scrypt Better Auth uses; for server-side password writes. */
export { hashPassword, verifyStoredPassword };
