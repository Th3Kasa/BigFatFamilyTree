import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { memberRead } from "@/lib/data/read";
import { completeConnection, DriveError } from "@/lib/drive/client";
import { BadKeyError } from "@/lib/drive/crypto";
import { driveCallbackUrl } from "@/lib/drive/redirect";
import { getViewer } from "@/lib/timeline/viewer";
import { errorMessage } from "@/lib/db/errors";

const STATE_COOKIE = "bfft_drive_state";

function sameState(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** Google sends the admin back here after they allow (or refuse) Drive access. */
export async function GET(request: NextRequest) {
  const back = (status: string) => {
    const res = NextResponse.redirect(new URL(`/admin?drive=${status}`, request.url));
    res.cookies.delete({ name: STATE_COOKIE, path: "/api/drive" });
    return res;
  };

  const params = request.nextUrl.searchParams;
  if (!sameState(params.get("state"), request.cookies.get(STATE_COOKIE)?.value)) return back("expired");
  if (params.get("error")) return back("cancelled");
  const code = params.get("code");
  if (!code) return back("cancelled");

  const viewer = await memberRead((await getSessionUser())?.id, "drive:callback", (tx) => getViewer(tx), null);
  if (!viewer?.isAdmin) return back("forbidden");

  try {
    await completeConnection(code, driveCallbackUrl(), viewer.userId);
    return back("connected");
  } catch (e) {
    console.error("[drive] connect failed:", errorMessage(e));
    if (e instanceof BadKeyError) return back("bad-key");
    if (e instanceof DriveError && e.status === 400) return back("missing-permission");
    if (e instanceof DriveError && e.code !== "unknown") return back(e.code);
    return back("failed");
  }
}
