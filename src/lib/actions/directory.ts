"use server";

import { asc, desc, isNull } from "drizzle-orm";
import { getSessionUser } from "@/lib/auth/session";
import { withUser } from "@/lib/db/client";
import { events, people } from "@/lib/db/schema";
import { signRowPhotos } from "@/lib/storage/sign";
import type { Directory, DirectoryPerson, DirectoryStory } from "@/lib/client/family-directory";

/**
 * The family directory for the top-bar search, the mobile people sheet and the
 * Add menu's person picker (src/lib/client/family-directory.ts). Read as the
 * signed-in member (withUser), so RLS applies exactly as it did when the
 * browser queried Supabase with the member's session: signed out, or not yet
 * approved, the directory is empty.
 */
export async function loadFamilyDirectory(): Promise<Directory> {
  const user = await getSessionUser();
  if (!user) return { people: [], stories: [] };

  // One transaction, two statements in turn (a transaction runs one query at a time).
  const [peopleRows, storyRows] = await withUser(user.id, async (tx) => {
    const peopleRows = await tx
      .select({
        id: people.id,
        slug: people.slug,
        given_en: people.given_en,
        given_ar: people.given_ar,
        family_name_en: people.family_name_en,
        family_name_ar: people.family_name_ar,
        photo_url: people.photo_url,
        gender: people.gender,
        birth_date: people.birth_date,
        death_date: people.death_date,
        is_placeholder: people.is_placeholder,
      })
      .from(people)
      .where(isNull(people.deleted_at))
      .orderBy(asc(people.given_en));
    const storyRows = await tx
      .select({
        id: events.id,
        person_id: events.person_id,
        type: events.type,
        location: events.location,
        story_en: events.story_en,
        story_ar: events.story_ar,
      })
      .from(events)
      .orderBy(desc(events.created_at))
      .limit(500);
    return [peopleRows, storyRows] as const;
  });

  // Placeholder cards (unknown parents) aren't people to search for.
  const visible: DirectoryPerson[] = peopleRows
    .filter((p) => !p.is_placeholder)
    .map((p) => ({
      id: p.id,
      slug: p.slug,
      given_en: p.given_en,
      given_ar: p.given_ar,
      family_name_en: p.family_name_en,
      family_name_ar: p.family_name_ar,
      photo_url: p.photo_url,
      gender: p.gender,
      birth_date: p.birth_date,
      death_date: p.death_date,
    }));
  // The photos bucket is private: every photo becomes its /api/photo link.
  const signed = await signRowPhotos(null, visible);
  const stories: DirectoryStory[] = storyRows;
  return { people: signed, stories };
}
