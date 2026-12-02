import "server-only";
import { eq } from "drizzle-orm";
import { getSessionUser } from "@/lib/auth/session";
import type { Tx } from "@/lib/db/client";
import { inSavepoint } from "@/lib/db/result";
import { people, profiles } from "@/lib/db/schema";
import { isApproved } from "@/lib/members/approval";

export type Viewer = {
  userId: string;
  approved: boolean;
  isAdmin: boolean;
  /** The person on the tree this member's account is linked to, if any. */
  personId: string | null;
  /** Shown as the author of their posts and comments. */
  name: string;
};

/**
 * The signed-in member, with what the timeline needs to know about them. Null
 * when signed out (or their profile can't be read). `tx` is that member's own
 * transaction (withUser with the session user's id); the reads run in a
 * savepoint, so a failure leaves the caller's transaction usable.
 */
export async function getViewer(tx: Tx): Promise<Viewer | null> {
  const user = await getSessionUser();
  if (!user) return null;
  const { data: rows } = await inSavepoint(tx, (sp) =>
    sp
      .select({
        role: profiles.role,
        approved_at: profiles.approved_at,
        is_super_admin: profiles.is_super_admin,
        person_id: profiles.person_id,
        display_name: profiles.display_name,
        full_name: profiles.full_name,
        first_name: profiles.first_name,
        last_name: profiles.last_name,
      })
      .from(profiles)
      .where(eq(profiles.id, user.id))
      .limit(1),
  );
  const p = rows?.[0];
  if (!p) return null;

  let name = [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || p.display_name?.trim() || p.full_name?.trim() || "";
  if (!name && p.person_id) {
    const personId = p.person_id;
    const { data: found } = await inSavepoint(tx, (sp) =>
      sp
        .select({
          given_en: people.given_en,
          family_name_en: people.family_name_en,
          given_ar: people.given_ar,
          family_name_ar: people.family_name_ar,
        })
        .from(people)
        .where(eq(people.id, personId))
        .limit(1),
    );
    const person = found?.[0];
    if (person) name = [person.given_en ?? person.given_ar, person.family_name_en ?? person.family_name_ar].filter(Boolean).join(" ");
  }
  return {
    userId: user.id,
    approved: isApproved(p),
    isAdmin: p.role === "admin" || !!p.is_super_admin,
    personId: p.person_id,
    name: (name || "A family member").slice(0, 120),
  };
}
