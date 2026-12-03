import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getSessionCookie } from "better-auth/cookies";
import { checkLimit, checkLimitStrict } from "@/lib/ratelimit";
import { env } from "@/lib/env";
import { isApproved } from "@/lib/members/approval";
import { AUTH_COOKIE_PREFIX, getAuth } from "@/lib/auth/server";
import { withUser } from "@/lib/db/client";
import { profiles } from "@/lib/db/schema";
import {
  APPROVAL_COOKIE,
  APPROVAL_TTL_SECONDS,
  decideAccess,
  isStaticFile,
  requiresApproval,
  signApproval,
  verifyApproval,
} from "@/lib/auth/gate";

// /api/me/status checks the session itself and answers signed-out callers with
// a 401 (a JSON poller can't follow a redirect to the login page).
// Exact-match only, so a route added later under the same path never becomes
// public by accident.
const PUBLIC_EXACT = ["/api/me/status"];
const PUBLIC_PREFIXES = ["/login", "/update-password", "/api/auth", "/_next", "/favicon.ico", "/privacy"];

// File extensions that should bypass auth (static assets under /public).
// Includes images, fonts, icons, and OG/manifest files.
const PUBLIC_FILE_EXT =
  /\.(png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|eot|css|js|map|webmanifest|txt|xml)$/i;

export function isPublicPath(pathname: string): boolean {
  // The home route is public: signed-out visitors see the landing page
  // (rendered by src/app/page.tsx, which loads no family data); the family data
  // itself stays behind auth + RLS.
  if (pathname === "/") return true;
  if (PUBLIC_FILE_EXT.test(pathname)) return true;
  if (PUBLIC_EXACT.includes(pathname)) return true;
  return PUBLIC_PREFIXES.some(
    (p) =>
      pathname === p ||
      pathname.startsWith(p + "/") ||
      pathname.startsWith(p + "."),
  );
}

/**
 * Better Auth endpoints that check a credential or send an email: limited per
 * IP here, failing CLOSED (Better Auth's own limiter is off). Session reads and
 * sign-out are not credentials and stay unlimited.
 */
export function isCredentialEndpoint(pathname: string, method: string): boolean {
  if (!pathname.startsWith("/api/auth/")) return false;
  if (pathname === "/api/auth/get-session" || pathname === "/api/auth/sign-out") return false;
  return method === "POST" || pathname.startsWith("/api/auth/magic-link/verify") || pathname.startsWith("/api/auth/reset-password/");
}

/** Which per-IP budget a credential endpoint draws from. */
export function credentialLimiterFor(pathname: string): "authSignIn" | "auth" {
  return pathname.replace(/\/+$/, "") === "/api/auth/sign-in/email" ? "authSignIn" : "auth";
}

/**
 * The R2 origins the browser may connect to: this account's endpoint and this
 * bucket's virtual-hosted address (presigned upload URLs are
 * https://<bucket>.<account>.r2.cloudflarestorage.com/...). Never a wildcard,
 * which would let a script send data to anyone's R2 bucket. Values that don't
 * look like an account id / bucket name give no R2 origin at all (uploads then
 * fail closed).
 */
export function r2ConnectSources(accountId: string | undefined, bucket: string | undefined): string[] {
  if (!accountId || !/^[0-9a-f]{32}$/i.test(accountId)) return [];
  const account = accountId.toLowerCase();
  const out = [`https://${account}.r2.cloudflarestorage.com`];
  if (bucket && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) out.push(`https://${bucket}.${account}.r2.cloudflarestorage.com`);
  return out;
}

/** The Content-Security-Policy. Browser uploads go straight to R2 with presigned URLs. */
export function contentSecurityPolicy(isDevelopment: boolean, r2Sources: readonly string[]): string {
  const connect = ["'self'", ...r2Sources].join(" ");
  return `default-src 'self'; img-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""}; style-src 'self' 'unsafe-inline'; connect-src ${connect}; font-src 'self' data:; worker-src blob:; frame-src https://www.youtube-nocookie.com https://www.facebook.com https://www.instagram.com; frame-ancestors 'none'`;
}

let r2Sources: string[] | null = null;

/** R2 origins from the environment (not secrets), read once. Unreadable env: none. */
function configuredR2Sources(): string[] {
  if (r2Sources) return r2Sources;
  try {
    const e = env();
    r2Sources = r2ConnectSources(e.R2_ACCOUNT_ID, e.R2_BUCKET);
  } catch (err) {
    console.error("[middleware] R2 origin unavailable for the CSP:", err instanceof Error ? err.message : err);
    return [];
  }
  return r2Sources;
}

function applySecurityHeaders(res: NextResponse) {
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.headers.set(
    "Strict-Transport-Security",
    "max-age=63072000; includeSubDomains; preload",
  );
  res.headers.set("Content-Security-Policy", contentSecurityPolicy(process.env.NODE_ENV === "development", configuredR2Sources()));
  return res;
}

function clientIp(request: NextRequest): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

/**
 * The signed-in user for routing, plus any Set-Cookie headers Better Auth
 * produced (a session extended today, a refreshed cookie cache). No session
 * cookie means no lookup at all. A failed lookup reads as signed out. This may
 * answer from Better Auth's signed cookie cache (60 seconds,
 * SESSION_COOKIE_CACHE_SECONDS): routing only; server code re-checks the
 * database on every request (lib/auth/session.ts).
 */
async function sessionFor(request: NextRequest): Promise<{ userId: string | null; setCookies: string[] }> {
  if (!getSessionCookie(request, { cookiePrefix: AUTH_COOKIE_PREFIX })) return { userId: null, setCookies: [] };
  try {
    const { headers, response } = await getAuth().api.getSession({ headers: request.headers, returnHeaders: true });
    return { userId: response?.user.id ?? null, setCookies: headers.getSetCookie() };
  } catch (e) {
    console.error("[middleware] session lookup failed:", e instanceof Error ? e.message : e);
    return { userId: null, setCookies: [] };
  }
}

/**
 * Append Better Auth's Set-Cookie headers. Call it LAST on a response: any later
 * res.cookies.set/delete rewrites the Set-Cookie list from its own copy and
 * would drop these.
 */
function withCookies(res: NextResponse, setCookies: string[]): NextResponse {
  for (const c of setCookies) res.headers.append("Set-Cookie", c);
  return res;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Static files under /public need no session: skip every network call.
  if (isStaticFile(pathname)) {
    return applySecurityHeaders(NextResponse.next());
  }

  const tooMany = () =>
    applySecurityHeaders(new NextResponse("Too many requests", { status: 429, headers: { "Retry-After": "60" } }));

  if (isCredentialEndpoint(pathname, request.method)) {
    // Email + password sign-in has its own, tighter per-IP budget (10 a
    // minute); a per-account budget is applied inside Better Auth (lib/auth/server.ts).
    const limit = await checkLimitStrict(credentialLimiterFor(pathname), clientIp(request));
    if (limit.unavailable) {
      return applySecurityHeaders(
        new NextResponse("Sign-in is busy. Please try again shortly.", { status: 503, headers: { "Retry-After": "30" } }),
      );
    }
    if (!limit.success) return tooMany();
  } else if (pathname.startsWith("/login")) {
    const { success } = await checkLimit("auth", clientIp(request));
    if (!success) return tooMany();
  }

  const { userId, setCookies } = await sessionFor(request);

  // Approval: only asked for signed-in users on app routes. A signed cookie
  // (5 minutes) means approved members cost zero extra queries; everyone else
  // costs one read of their own profile row (as that member, RLS applies).
  let approved: boolean | null = null;
  let cookieToSet: string | null = null;
  let clearCookie = false;
  if (userId && requiresApproval(pathname)) {
    const secret = env().APP_HMAC_SECRET;
    if (await verifyApproval(request.cookies.get(APPROVAL_COOKIE)?.value, userId, secret)) {
      approved = true;
    } else {
      try {
        const [row] = await withUser(userId, (tx) =>
          tx
            .select({ role: profiles.role, approved_at: profiles.approved_at })
            .from(profiles)
            .where(eq(profiles.id, userId))
            .limit(1),
        );
        approved = isApproved(row ?? null);
        if (approved) cookieToSet = await signApproval(userId, secret);
        else clearCookie = true;
      } catch (e) {
        // Routing is a convenience; RLS is the gate. Fail open, don't cache.
        console.error("[middleware] approval lookup failed:", e instanceof Error ? e.message : e);
      }
    }
  }

  const search = request.nextUrl.search;
  const decision = decideAccess({
    pathname,
    search,
    isPublic: isPublicPath(pathname),
    signedIn: !!userId,
    approved,
  });

  if (decision.kind === "login") {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("next", decision.next);
    return applySecurityHeaders(withCookies(NextResponse.redirect(url), setCookies));
  }
  if (decision.kind === "welcome") {
    const url = request.nextUrl.clone();
    url.pathname = "/welcome";
    url.search = "";
    const redirect = NextResponse.redirect(url);
    if (clearCookie) redirect.cookies.delete(APPROVAL_COOKIE);
    return applySecurityHeaders(withCookies(redirect, setCookies));
  }

  const response = NextResponse.next();
  if (cookieToSet) {
    response.cookies.set(APPROVAL_COOKIE, cookieToSet, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: APPROVAL_TTL_SECONDS,
    });
  }
  if (clearCookie) response.cookies.delete(APPROVAL_COOKIE);
  return applySecurityHeaders(withCookies(response, setCookies));
}

export const config = {
  // Node.js runtime: the session and approval lookups use the database driver.
  runtime: "nodejs",
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
