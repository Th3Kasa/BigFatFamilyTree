import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { inSavepoint } from "@/lib/db/result";
import {
  ClaimSearchLimitError,
  hasFullName,
  normalizeClaimQuery,
  toClaimCandidate,
  type ClaimRow,
} from "./claim-query";
import type { ClaimCandidate } from "./types";

/**
 * People who might be the signed-in member (first AND family name required;
 * a daily limit applies to accounts waiting for access), for "Find yourself". An account
 * that is still waiting for access cannot read `people`, so this goes through
 * public.search_people_for_claim() (SECURITY DEFINER): at most 20 rows with a
 * few display columns and the birth YEAR only, ranked exact birth date, then
 * birth year, then name closeness. Parents come back as names so the member
 * can tell two "Omar"s apart; `claimed` greys out someone who already has an
 * account.
 *
 * `tx` is the member's own transaction (withUser): both functions answer for
 * auth.uid(). Each call runs in a savepoint, so a refusal or error leaves the
 * caller's transaction usable. Throws ClaimSearchLimitError at the daily
 * limit; any other error gives no results, as before.
 */
export async function searchClaimCandidates(
  tx: Tx,
  opts: { query: string; dob: string | null; limit?: number },
): Promise<ClaimCandidate[]> {
  const normalized = normalizeClaimQuery(opts.query, opts.dob);
  if (!normalized.ok || !hasFullName(normalized.input.q)) return [];
  const { q, dob } = normalized.input;

  const { data, error } = await inSavepoint(tx, (sp) =>
    sp.execute<ClaimRow>(sql`select * from public.search_people_for_claim(${q}::text, ${dob}::date)`),
  );
  if (error?.hint === "claim_search_limit") throw new ClaimSearchLimitError();
  if (error || !data) return [];

  const { data: claimedData } = await inSavepoint(tx, (sp) =>
    sp.execute<{ id: string }>(sql`select c as id from public.claimed_person_ids() as c`),
  );
  const claimed = new Set<string>((claimedData?.rows ?? []).map((r) => r.id));

  return data.rows.slice(0, opts.limit ?? 20).map((row) => toClaimCandidate(row, claimed));
}
