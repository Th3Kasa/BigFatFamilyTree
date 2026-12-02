import "server-only";
import { desc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { inSavepoint } from "@/lib/db/result";
import { linkRequests, profiles, relativeSuggestions } from "@/lib/db/schema";
import { isApproved } from "./approval";
import { toPersonSummary, type ClaimRow } from "./claim-query";
import { fetchCurrentPerson } from "./current-person";
import { journeyScreen, latestRequestState, type JourneyScreen, type RequestState } from "./journey";
import { searchClaimCandidates } from "./search";
import { ClaimSearchLimitError } from "./claim-query";
import type { ClaimCandidate, CurrentPerson, MySuggestion, PersonSummary } from "./types";

export type WelcomeData = {
  screen: JourneyScreen;
  approved: boolean;
  fullName: string;
  linked: CurrentPerson | null;
  /** Their open request: the person they picked, or null person = "not in the tree yet". */
  pending: { person: PersonSummary | null } | null;
  request: RequestState;
  initialResults: ClaimCandidate[];
  suggestions: MySuggestion[];
  /** Always null for now: waiting accounts are told "the family admins", never a name. */
  adminName: string | null;
};

/**
 * Everything /welcome renders. Works for accounts that cannot read `people` yet.
 * `tx` is the member's own transaction (withUser). Every read runs in a
 * savepoint and a failed one gives the same empty value as before (no profile,
 * no requests, no suggestions), so this never throws on a database error.
 */
export async function loadWelcomeData(
  tx: Tx,
  user: { id: string; user_metadata?: Record<string, unknown> | null },
): Promise<WelcomeData> {
  const { data: profileRows } = await inSavepoint(tx, (sp) =>
    sp
      .select({
        full_name: profiles.full_name,
        display_name: profiles.display_name,
        date_of_birth: profiles.date_of_birth,
        person_id: profiles.person_id,
        role: profiles.role,
        approved_at: profiles.approved_at,
        onboarded_at: profiles.onboarded_at,
      })
      .from(profiles)
      .where(eq(profiles.id, user.id))
      .limit(1),
  );
  const { data: requests } = await inSavepoint(tx, (sp) =>
    sp
      .select({ status: linkRequests.status, created_at: linkRequests.created_at })
      .from(linkRequests)
      .where(eq(linkRequests.profile_id, user.id)),
  );
  const { data: suggestionRows } = await inSavepoint(tx, (sp) =>
    sp
      .select({
        id: relativeSuggestions.id,
        name: relativeSuggestions.name,
        relation: relativeSuggestions.relation,
        status: relativeSuggestions.status,
        created_at: relativeSuggestions.created_at,
      })
      .from(relativeSuggestions)
      .where(eq(relativeSuggestions.suggested_by, user.id))
      .orderBy(desc(relativeSuggestions.created_at))
      .limit(20),
  );
  const profile = profileRows?.[0] ?? null;

  const approved = isApproved(profile);
  const fullName =
    profile?.full_name ?? (user.user_metadata?.full_name as string | undefined) ?? profile?.display_name ?? "";
  // display_name defaults to the email's local part for accounts that never typed a name.
  const prefill = fullName.includes("@") ? "" : fullName;

  const linked = profile?.person_id ? await fetchCurrentPerson(tx, user.id) : null;
  const request = latestRequestState(requests ?? []);
  const screen = journeyScreen({
    signedIn: true,
    approved,
    linked: !!profile?.person_id,
    request,
    onboarded: profile?.onboarded_at != null,
  });

  let pending: WelcomeData["pending"] = null;
  if (!linked && request === "pending") {
    const { data: row } = await inSavepoint(tx, (sp) => sp.execute<ClaimRow>(sql`select * from public.my_pending_claim_person()`));
    const claimRow = row?.rows[0];
    pending = { person: claimRow ? toPersonSummary(claimRow) : null };
  }

  // Accounts waiting for access are never told which admin to ask (no names).
  const adminName: string | null = null;

  let initialResults: ClaimCandidate[] = [];
  if (!linked && !pending && screen !== "declined") {
    try {
      initialResults = await searchClaimCandidates(tx, { query: prefill, dob: profile?.date_of_birth ?? null });
    } catch (e) {
      if (!(e instanceof ClaimSearchLimitError)) throw e;
    }
  }

  return {
    screen,
    approved,
    fullName: prefill,
    linked,
    pending,
    request,
    initialResults,
    suggestions: (suggestionRows ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      relation: s.relation,
      status: s.status,
      createdAt: s.created_at,
    })),
    adminName,
  };
}
