import "server-only";
import { NextResponse } from "next/server";
import { getSignedInUserId } from "@/lib/members/auth";
import { isApproved } from "@/lib/members/approval";
import { checkLimit } from "@/lib/ratelimit";
import type { MyStatus } from "@/lib/members/status-poll";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * "Has an admin let me in / linked me yet?" for the signed-in caller only,
 * polled by /welcome and by members inside the app who aren't linked yet.
 * Reads the caller's own profile row with their own session (RLS:
 * profiles_select_self) and answers with two booleans, nothing else.
 */
export async function GET() {
  const auth = await getSignedInUserId();
  if (!auth) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });

  // Polling is 2-4 calls a minute; the generic limit (60/min) only stops scripts.
  const { success } = await checkLimit("generic", auth.userId);
  if (!success) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });

  const { data, error } = await auth.supabase
    .from("profiles")
    .select("role, approved_at, person_id")
    .eq("id", auth.userId)
    .maybeSingle();
  if (error) {
    console.error("[me/status] profile lookup failed:", error.message);
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  }

  const status: MyStatus = { approved: isApproved(data), linked: data?.person_id != null };
  return NextResponse.json(status, { headers: NO_STORE });
}
