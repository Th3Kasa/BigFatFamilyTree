import "server-only";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { env } from "@/lib/env";
import { MAX_FAMILY_UPLOAD_BYTES_PER_DAY, MAX_UPLOAD_BYTES_PER_DAY, UPLOAD_BUDGET_UNIT } from "@/lib/media/limits";

let _limiters: {
  auth: Ratelimit;
  authSignIn: Ratelimit;
  signInAccount: Ratelimit;
  signInAccountDay: Ratelimit;
  extraction: Ratelimit;
  upload: Ratelimit;
  photoUpload: Ratelimit;
  uploadBudget: Ratelimit;
  uploadBudgetFamily: Ratelimit;
  generic: Ratelimit;
  bootstrap: Ratelimit;
  pinIp: Ratelimit;
  pinFail: Ratelimit;
  pinFailDay: Ratelimit;
  pinFirst: Ratelimit;
  pinFirstDay: Ratelimit;
  familyPin: Ratelimit;
  pinJoin: Ratelimit;
} | null = null;

function getLimiters() {
  if (_limiters) return _limiters;
  const e = env();
  const redis = new Redis({
    url: e.UPSTASH_REDIS_REST_URL,
    token: e.UPSTASH_REDIS_REST_TOKEN,
  });
  _limiters = {
    auth: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(30, "1 m"), prefix: "rl:auth" }),
    // Email + password sign-in (POST /api/auth/sign-in/email): per IP in
    // middleware.ts, and per account (sha256 of the address) in a Better Auth
    // before-hook (src/lib/auth/server.ts), consumed BEFORE the password is checked
    // and reset by a successful sign-in. Addresses with no account count too.
    authSignIn: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(10, "1 m"), prefix: "rl:auth-signin" }),
    signInAccount: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(10, "15 m"), prefix: "rl:signin-acct" }),
    signInAccountDay: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(30, "24 h"), prefix: "rl:signin-acct-day" }),
    extraction: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(10, "1 h"),
      prefix: "rl:extract",
    }),
    upload: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(20, "1 h"),
      prefix: "rl:upload",
    }),
    // Profile photos (src/lib/storage/upload-actions.ts startPhotoUpload), per
    // member: one token per signed upload URL, each at most 5 MB. Its own
    // counter, so setting avatars across the tree doesn't eat timeline uploads.
    photoUpload: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(60, "1 h"),
      prefix: "rl:photo-upload",
    }),
    // Photo bytes per 24 hours, in UPLOAD_BUDGET_UNIT tokens, taken atomically
    // before any upload starts and never given back for a discarded upload.
    uploadBudget: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(MAX_UPLOAD_BYTES_PER_DAY / UPLOAD_BUDGET_UNIT, "24 h"),
      prefix: "rl:upload-budget",
    }),
    uploadBudgetFamily: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(MAX_FAMILY_UPLOAD_BYTES_PER_DAY / UPLOAD_BUDGET_UNIT, "24 h"),
      prefix: "rl:upload-budget-family",
    }),
    generic: new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(60, "1 m"),
      prefix: "rl:gen",
    }),
    // First-admin bootstrap (app/(auth)/login/actions.ts ensureBootstrapUser),
    // per client IP (sha256), taken before the allowlist is even checked.
    bootstrap: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(10, "1 m"), prefix: "rl:bootstrap" }),
    // PIN sign-in (src/lib/auth/pin-session.ts). pinFail / pinFailDay count tries
    // per account (consumed BEFORE the attempt, reset on success): 5 in 15
    // minutes locks it for the rest of the window; 10 in 24 hours locks it for
    // the rest of the day (an admin's Reset PIN clears both).
    pinIp: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(20, "15 m"), prefix: "rl:pin-ip" }),
    pinFail: new Ratelimit({ redis, limiter: Ratelimit.fixedWindow(5, "15 m"), prefix: "rl:pin-fail" }),
    pinFailDay: new Ratelimit({ redis, limiter: Ratelimit.fixedWindow(10, "24 h"), prefix: "rl:pin-fail-day" }),
    // Sign-in by first name + PIN: a first name alone is guessable, so tries are
    // also capped per normalised first name (20 / 15 minutes, 50 / day), before
    // the account is even resolved. Never reset on success.
    pinFirst: new Ratelimit({ redis, limiter: Ratelimit.fixedWindow(20, "15 m"), prefix: "rl:pin-first" }),
    pinFirstDay: new Ratelimit({ redis, limiter: Ratelimit.fixedWindow(50, "24 h"), prefix: "rl:pin-first-day" }),
    familyPin: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(10, "1 h"), prefix: "rl:family-pin" }),
    // Accounts created per IP (join), taken just before the account is created.
    pinJoin: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(5, "1 h"), prefix: "rl:pin-join" }),
  };
  return _limiters;
}

export const limiters = new Proxy({} as ReturnType<typeof getLimiters>, {
  get(_t, prop: string) {
    return getLimiters()[prop as keyof ReturnType<typeof getLimiters>];
  },
});

export type LimiterKey = keyof ReturnType<typeof getLimiters>;

/** What a failed Upstash call may log: its message only, never the error object (request details, token). */
function reason(err: unknown): string {
  return err instanceof Error ? err.message : "unknown";
}

// Fails open: if Upstash is unreachable (outage, or a free-tier database
// deleted for inactivity) the request is allowed and the error logged, rather
// than taking down every route that is rate limited. Credential endpoints use
// the fail-closed checkLimitStrict() below instead (middleware.ts; Better
// Auth's own limiter is off), so sign-in stays protected meanwhile.
export async function checkLimit(key: LimiterKey, identifier: string) {
  try {
    const { success, limit, remaining, reset } = await getLimiters()[key].limit(identifier);
    return { success, limit, remaining, reset };
  } catch (err) {
    console.error(`[ratelimit] "${key}" check failed; allowing request`, reason(err));
    return { success: true, limit: 0, remaining: 0, reset: 0 };
  }
}

// ── fail-closed variants, for credentials ────────────────────────────────────
// A PIN is only 4 digits, so unlike checkLimit() these REFUSE when Upstash is
// unreachable: no counter, no attempt. Callers show a friendly "try again shortly".

export type StrictResult = { success: boolean; unavailable: boolean; reset: number; remaining: number };

/** Consume one token (or `rate` tokens). Fails closed. */
export async function checkLimitStrict(key: LimiterKey, identifier: string, rate = 1): Promise<StrictResult> {
  try {
    const { success, reset, remaining, reason } = await getLimiters()[key].limit(identifier, rate === 1 ? undefined : { rate });
    // On a slow Redis the library gives up and ALLOWS the request ("timeout").
    if (reason === "timeout") {
      console.error(`[ratelimit] "${key}" timed out; refusing`);
      return { success: false, unavailable: true, reset: 0, remaining: 0 };
    }
    return { success, unavailable: false, reset, remaining };
  } catch (err) {
    console.error(`[ratelimit] "${key}" unavailable; refusing`, reason(err));
    return { success: false, unavailable: true, reset: 0, remaining: 0 };
  }
}

/** Read how many tokens are left WITHOUT consuming one. Fails closed. */
export async function remainingStrict(
  key: LimiterKey,
  identifier: string,
): Promise<{ remaining: number; reset: number; unavailable: boolean }> {
  try {
    const { remaining, reset } = await getLimiters()[key].getRemaining(identifier);
    return { remaining, reset, unavailable: false };
  } catch (err) {
    console.error(`[ratelimit] "${key}" unavailable; refusing`, reason(err));
    return { remaining: 0, reset: 0, unavailable: true };
  }
}

/** Give back `rate` tokens taken for work that then didn't happen. Best effort. */
export async function refundLimit(key: LimiterKey, identifier: string, rate: number): Promise<void> {
  try {
    await getLimiters()[key].limit(identifier, { rate: -rate });
  } catch (err) {
    console.error(`[ratelimit] "${key}" refund failed`, reason(err));
  }
}

/** Forget an identifier's counter (a successful sign-in clears its failed tries). Best effort. */
export async function resetLimit(key: LimiterKey, identifier: string): Promise<void> {
  try {
    await getLimiters()[key].resetUsedTokens(identifier);
  } catch (err) {
    console.error(`[ratelimit] "${key}" reset failed`, reason(err));
  }
}
