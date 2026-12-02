"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { memberDb } from "@/lib/db/member";
import { events } from "@/lib/db/schema";
import { eventSchema } from "@/lib/validation/events";
import type { ActionState } from "@/lib/actions/people";
import { OUT_OF_SCOPE, writeErrorMessage } from "@/lib/people/write-errors";

export async function createEvent(
  personId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState & { id?: string }> {
  const raw = {
    type: formData.get("type")?.toString(),
    custom_label: formData.get("custom_label")?.toString(),
    date_value: formData.get("date_value")?.toString(),
    date_precision: formData.get("date_precision")?.toString() ?? "exact",
    location: formData.get("location")?.toString(),
    story_en: formData.get("story_en")?.toString(),
    story_ar: formData.get("story_ar")?.toString(),
  };

  const parsed = eventSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join(".");
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return { success: false, error: "Please fix the highlighted fields.", fieldErrors };
  }

  // As the signed-in member: RLS decides whose events they may add.
  const db = await memberDb();
  const userId = db.userId;
  if (!userId) return { success: false, error: "Not signed in." };

  const { data, error } = await db.run((tx) =>
    tx
      .insert(events)
      .values({
        person_id: personId,
        ...parsed.data,
        source_type: "family_contribution",
        contributed_by: userId,
      })
      .returning({ id: events.id }),
  );

  if (error) return { success: false, error: writeErrorMessage(error) };

  revalidatePath(`/person/${personId}`);
  return { success: true, id: data[0].id };
}

export async function deleteEvent(
  eventId: string,
  personId: string,
): Promise<ActionState> {
  const db = await memberDb();
  const { data: removed, error } = await db.run((tx) =>
    tx.delete(events).where(eq(events.id, eventId)).returning({ id: events.id }),
  );
  if (error) return { success: false, error: writeErrorMessage(error) };
  // RLS skips events outside the member's close family without an error.
  if (!removed || removed.length === 0) return { success: false, error: OUT_OF_SCOPE };

  revalidatePath(`/person/${personId}`);
  return { success: true };
}
