import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { memberRead } from "@/lib/data/read";
import { authUrl, driveConfig } from "@/lib/drive/client";
import { driveCallbackUrl } from "@/lib/drive/redirect";
import { getViewer } from "@/lib/timeline/viewer";

const STATE_COOKIE = "bfft_drive_state";

/** Admins only: send the browser to Google to connect the family Drive. */
export async function GET(request: NextRequest) {
  const viewer = await memberRead((await getSessionUser())?.id, "drive:connect", (tx) => getViewer(tx), null);
  if (!viewer?.isAdmin) return NextResponse.redirect(new URL("/admin?drive=forbidden", request.url));
  if (!driveConfig()) return NextResponse.redirect(new URL("/admin?drive=not-configured", request.url));

  const state = randomBytes(24).toString("base64url");
  const redirectUri = driveCallbackUrl();
  const res = NextResponse.redirect(authUrl(redirectUri, state));
  res.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/drive",
    maxAge: 600,
  });
  return res;
}
