import { type NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE_PREFIX, getAuth } from "@/lib/auth/server";
import { forgetCurrentDevice } from "@/lib/auth/pin-device-store";
import { errorMessage } from "@/lib/db/errors";

/** Every cookie Better Auth may have set for the session, with and without the __Secure- prefix. */
const SESSION_COOKIES = ["session_token", "session_data", "dont_remember"].flatMap((n) => [
  `${AUTH_COOKIE_PREFIX}.${n}`,
  `__Secure-${AUTH_COOKIE_PREFIX}.${n}`,
]);

export async function POST(request: NextRequest) {
  // Ends the session in the database (not just the cookie). A missing or
  // already-expired session is fine: the cookies are cleared below either way.
  let setCookies: string[] = [];
  try {
    const { headers } = await getAuth().api.signOut({ headers: request.headers, returnHeaders: true });
    setCookies = headers.getSetCookie();
  } catch (e) {
    console.error("[signout] could not end the session:", errorMessage(e));
  }
  // Signing out also forgets "remember this device" here: the next person to
  // use this browser sees the full sign-in form, not "Welcome back".
  await forgetCurrentDevice();

  const res = NextResponse.redirect(`${request.nextUrl.origin}/login`, { status: 302 });
  for (const name of SESSION_COOKIES) {
    if (request.cookies.has(name)) res.cookies.set(name, "", { path: "/", maxAge: 0 });
  }
  for (const c of setCookies) res.headers.append("Set-Cookie", c);
  return res;
}
