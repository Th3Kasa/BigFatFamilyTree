import "server-only";
import { cache } from "react";
import { and, eq, isNull } from "drizzle-orm";
import { getSessionUser } from "@/lib/auth/session";
import { withUser, type Tx } from "@/lib/db/client";
import { errorMessage } from "@/lib/db/errors";
import { inSavepoint } from "@/lib/db/result";
import { people, profiles } from "@/lib/db/schema";
import { withSignedPhotos } from "@/lib/storage/photos";
import type { CurrentPerson } from "./types";

const CURRENT_PERSON_COLUMNS = {
  id: people.id,
  slug: people.slug,
  given_en: people.given_en,
  given_ar: people.given_ar,
  family_name_en: people.family_name_en,
  family_name_ar: people.family_name_ar,
  photo_url: people.photo_url,
} as const;

/**
 * The person the given account is confirmed to be, or null (not linked yet, the
 * person was removed or can't be read, or a database error). `tx` is the
 * member's own transaction (withUser). Never throws: callers (the root layout)
 * must keep rendering; the reads run in a savepoint so a failure leaves the
 * caller's transaction usable.
 */
export async function fetchCurrentPerson(tx: Tx, userId: string): Promise<CurrentPerson | null> {
  const { data: person } = await inSavepoint(tx, async (sp) => {
    const [profile] = await sp.select({ person_id: profiles.person_id }).from(profiles).where(eq(profiles.id, userId)).limit(1);
    const personId = profile?.person_id;
    if (!personId) return null;
    const [row] = await sp
      .select(CURRENT_PERSON_COLUMNS)
      .from(people)
      .where(and(eq(people.id, personId), isNull(people.deleted_at)))
      .limit(1);
    return row ?? null;
  });
  if (!person) return null;
  return (await withSignedPhotos(null, [person]))[0];
}

/**
 * Server helper: the signed-in user's linked person (id + slug + names) or null.
 * Memoised per request, so any number of server components can call it.
 */
export const getCurrentPerson = cache(async (): Promise<CurrentPerson | null> => {
  const user = await getSessionUser();
  if (!user) return null;
  try {
    return await withUser(user.id, (tx) => fetchCurrentPerson(tx, user.id));
  } catch (e) {
    console.error("[current-person] failed:", errorMessage(e));
    return null;
  }
});
