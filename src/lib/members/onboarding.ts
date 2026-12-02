import "server-only";
import { redirect } from "next/navigation";
import { eq, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { inSavepoint } from "@/lib/db/result";
import { profiles } from "@/lib/db/schema";
import { firstVisitAction, type HomeParams } from "./journey";
import { isApproved } from "./approval";

/**
 * Call at the top of the signed-in home page, with the member's own
 * transaction (withUser). The first time an approved, linked member opens the
 * app, send them to `/?tour=1`; when they arrive there, stamp
 * profiles.onboarded_at (through mark_onboarded(), the only way a member can
 * write it) so it never happens again. Never throws, except redirect()'s own
 * throw, which the caller must let through: a hiccup here must not stop the
 * tree from rendering. The database work runs in a savepoint, so a failure
 * leaves the caller's transaction usable.
 */
export async function handleFirstVisit(tx: Tx, userId: string, params: HomeParams): Promise<void> {
  const { data: action, error } = await inSavepoint(tx, async (sp) => {
    const [profile] = await sp
      .select({
        role: profiles.role,
        approved_at: profiles.approved_at,
        person_id: profiles.person_id,
        onboarded_at: profiles.onboarded_at,
      })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);
    if (!profile) return "none" as const;
    const next = firstVisitAction({
      approved: isApproved(profile),
      linked: profile.person_id != null,
      onboarded: profile.onboarded_at != null,
      hasTourParam: typeof params.tour === "string" ? params.tour.length > 0 : (params.tour?.length ?? 0) > 0,
    });
    if (next === "mark-onboarded") await sp.execute(sql`select public.mark_onboarded()`);
    return next;
  });
  if (error) {
    console.error("[onboarding] first-visit check failed:", error.message);
    return;
  }
  // redirect() throws by design, so it stays outside the database work.
  if (action === "redirect-to-tour") redirect("/?tour=1");
}
