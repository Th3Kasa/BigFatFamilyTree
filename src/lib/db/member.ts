import "server-only";
import { getSessionUser } from "@/lib/auth/session";
import { withAnon, withUser, type Tx } from "./client";
import { attempt, type DbResult } from "./result";

// The replacement for the old cookie-session Supabase client in server actions.
//
// That client asked as the signed-in member (RLS applied as them) or, with no
// session, as `anon`, and every request was its own autocommit transaction.
// memberDb() keeps both: run() opens one transaction per call, as the session
// user from the verified Better Auth session (never from the request), or as
// anon when signed out, so a signed-out caller is refused by the same policies
// as before. Statements that used to be separate requests stay separate run()
// calls, so a later failure never undoes an earlier write the caller already
// reported on.

export type MemberDb = {
  /** The signed-in user's id, or null (queries then run as anon). */
  userId: string | null;
  /** Run `fn` in its own transaction; errors come back as `{ data: null, error }` like supabase-js. */
  run<T>(fn: (tx: Tx) => Promise<T>): Promise<DbResult<T>>;
};

export async function memberDb(): Promise<MemberDb> {
  const user = await getSessionUser();
  const userId = user?.id ?? null;
  return {
    userId,
    run: (fn) => attempt(() => (userId ? withUser(userId, fn) : withAnon(fn))),
  };
}
