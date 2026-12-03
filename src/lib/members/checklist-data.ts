import "server-only";
import { and, count, eq, isNull } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { inSavepoint } from "@/lib/db/result";
import { events, people, profiles, relativeSuggestions } from "@/lib/db/schema";
import { isApproved } from "./approval";
import { buildChecklist, type ChecklistData } from "./checklist";
import { errorMessage } from "@/lib/db/errors";

/**
 * The profile-completion checklist for a signed-in, approved member, or null
 * when there is nothing to show (not approved, not linked to a person yet, or
 * they dismissed it). `tx` is the member's own transaction (withUser). Never
 * throws; every read runs in a savepoint, so a failure leaves the caller's
 * transaction usable. A failed count reads as 0, as before.
 */
export async function loadProfileChecklist(tx: Tx, userId: string): Promise<ChecklistData | null> {
  try {
    const { data: profileRows } = await inSavepoint(tx, (sp) =>
      sp
        .select({
          role: profiles.role,
          approved_at: profiles.approved_at,
          person_id: profiles.person_id,
          checklist_dismissed_at: profiles.checklist_dismissed_at,
        })
        .from(profiles)
        .where(eq(profiles.id, userId))
        .limit(1),
    );
    const profile = profileRows?.[0];
    if (!profile || !isApproved(profile) || !profile.person_id || profile.checklist_dismissed_at) return null;
    const personId = profile.person_id;

    const { data: personRows } = await inSavepoint(tx, (sp) =>
      sp
        .select({
          id: people.id,
          slug: people.slug,
          photo_url: people.photo_url,
          birth_date: people.birth_date,
          father_id: people.father_id,
          mother_id: people.mother_id,
        })
        .from(people)
        .where(and(eq(people.id, personId), isNull(people.deleted_at)))
        .limit(1),
    );
    const memories = await inSavepoint(tx, (sp) => sp.select({ n: count() }).from(events).where(eq(events.contributed_by, userId)));
    const suggestions = await inSavepoint(tx, (sp) =>
      sp.select({ n: count() }).from(relativeSuggestions).where(eq(relativeSuggestions.suggested_by, userId)),
    );
    const person = personRows?.[0];
    if (!person) return null;

    return buildChecklist({
      personRef: person.slug ?? person.id,
      canEdit: profile.role === "admin" || profile.role === "editor",
      hasPhoto: !!person.photo_url,
      hasBirthDate: !!person.birth_date?.trim(),
      hasParents: !!(person.father_id || person.mother_id),
      hasMemory: (memories.data?.[0]?.n ?? 0) > 0,
      invitedRelative: (suggestions.data?.[0]?.n ?? 0) > 0,
    });
  } catch (e) {
    console.error("[checklist] failed:", errorMessage(e));
    return null;
  }
}
