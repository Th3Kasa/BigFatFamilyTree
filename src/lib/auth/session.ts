import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { withUser } from "@/lib/db/client";
import { profiles } from "@/lib/db/schema";
import { getAuth } from "@/lib/auth/server";
import { toAccountUser, type AccountUser } from "@/lib/auth/account-user";
import { safeNextPath } from "@/lib/auth/safe-next";
import { errorMessage } from "@/lib/db/errors";

// Who is signed in, for server code (Better Auth sessions; replaced the old Supabase getUser call).
//
// Always checked against the database (the 60-second cookie cache is only for
// the middleware's routing), and memoised per request with React's cache(), so
// any number of server components and actions can ask without extra queries.

export type SessionUser = { id: string; email: string };

export type CurrentSession = {
  user: { id: string; email: string; name: string };
  session: { id: string; createdAt: Date; expiresAt: Date; authMethod: string | null };
};

/** The verified session (user + session row), or null. Never throws. */
export const getCurrentSession = cache(async (): Promise<CurrentSession | null> => {
  // Read the request headers OUTSIDE the try: during a static render this throws
  // Next's dynamic-usage signal, which must reach Next so the page is rendered
  // per request. Swallowing it would let a page prerender as "signed out".
  const requestHeaders = await headers();
  try {
    const result = await getAuth().api.getSession({
      headers: requestHeaders,
      query: { disableCookieCache: true },
    });
    if (!result) return null;
    const { user, session } = result;
    return {
      user: { id: user.id, email: user.email, name: user.name },
      session: {
        id: session.id,
        createdAt: new Date(session.createdAt),
        expiresAt: new Date(session.expiresAt),
        authMethod: typeof session.authMethod === "string" ? session.authMethod : null,
      },
    };
  } catch (e) {
    // An unreachable database must read as "signed out", never as a crash or a guess.
    console.error("[auth] session lookup failed:", errorMessage(e));
    return null;
  }
});

/** The signed-in user's id and email, or null. */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const current = await getCurrentSession();
  return current ? { id: current.user.id, email: current.user.email } : null;
});

/**
 * The signed-in user, or a redirect to the sign-in page (which brings them back
 * to `next`, a same-site path). For pages, layouts and server actions.
 */
export async function requireUser(next?: string): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) {
    const back = next ? safeNextPath(next) : "/";
    redirect(back === "/" ? "/login" : `/login?next=${encodeURIComponent(back)}`);
  }
  return user;
}

/** The signed-in account as the app shell shows it (login method + name from the member's own profile). */
export const getAccountUser = cache(async (): Promise<AccountUser | null> => {
  const user = await getSessionUser();
  if (!user) return null;
  try {
    const [profile] = await withUser(user.id, (tx) =>
      tx
        .select({ login_method: profiles.login_method, full_name: profiles.full_name })
        .from(profiles)
        .where(eq(profiles.id, user.id))
        .limit(1),
    );
    return toAccountUser(user, profile);
  } catch (e) {
    console.error("[auth] could not read the account profile:", errorMessage(e));
    return toAccountUser(user, null);
  }
});
