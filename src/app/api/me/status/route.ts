import "server-only";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { withUser } from "@/lib/db/client";
import { errorMessage } from "@/lib/db/errors";
import { profiles } from "@/lib/db/schema";
import { getSignedInUserId } from "@/lib/members/auth";
import { isApproved } from "@/lib/members/approval";
import { checkLimit } from "@/lib/ratelimit";
import type { MyStatus } from "@/lib/members/status-poll";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * "Has an admin let me in / linked me yet?" for the signed-in caller only,
 * polled by /welcome and by members inside the app who aren't linked yet.
 * Reads the caller's own profile row as the caller (withUser; RLS:
 * profiles_select_self) and answers with two booleans, nothing else.
 */
export async function GET() {
  const auth = await getSignedInUserId();
  if (!auth) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });

  // Polling is 2-4 calls a minute; the generic limit (60/min) only stops scripts.
  const { success } = await checkLimit("generic", auth.userId);
  if (!success) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });

  let data: { role: string; approved_at: string | null; person_id: string | null } | null;
  try {
    const rows = await withUser(auth.userId, (tx) =>
      tx
        .select({ role: profiles.role, approved_at: profiles.approved_at, person_id: profiles.person_id })
        .from(profiles)
        .where(eq(profiles.id, auth.userId))
        .limit(1),
    );
    data = rows[0] ?? null;
  } catch (e) {
    console.error("[me/status] profile lookup failed:", errorMessage(e));
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  }

  const status: MyStatus = { approved: isApproved(data), linked: data?.person_id != null };
  return NextResponse.json(status, { headers: NO_STORE });
}
