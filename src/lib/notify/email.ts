import "server-only";
import { eq } from "drizzle-orm";
import { attempt } from "@/lib/db/result";
import { people, profiles } from "@/lib/db/schema";
import { withService, type Tx } from "@/lib/db/service";
import { getDisplayName } from "@/lib/utils";
import { EMAIL_FROM, approvedEmail, newRequestEmail, newSuggestionEmail, type EmailPayload } from "./payloads";
import { errorMessage } from "@/lib/db/errors";

// Optional email notifications through the Resend REST API. Everything here is
// best-effort: no RESEND_API_KEY means "skip silently", and a failure is logged
// and swallowed so it can never block the action that triggered it. The public
// functions are meant to be run with next/server's after().

function apiKey(): string | null {
  const key = process.env.RESEND_API_KEY?.trim();
  return key ? key : null;
}

export async function sendEmail(to: string[], payload: EmailPayload): Promise<void> {
  const key = apiKey();
  if (!key || to.length === 0) return;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to,
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.error("[notify] Resend responded", res.status);
  } catch (e) {
    console.error("[notify] sending failed:", errorMessage(e));
  }
}

/** Never throws. Does nothing when no API key is configured. */
async function safely(fn: () => Promise<void>): Promise<void> {
  if (!apiKey()) return;
  try {
    await fn();
  } catch (e) {
    console.error("[notify] failed:", errorMessage(e));
  }
}

/**
 * One read with the service role, in its own transaction (as each supabase-js
 * request was). Server-only lookups of admins' and members' addresses, which
 * members can't read themselves. A failure gives null, as `data` was before.
 */
async function serviceRead<T>(fn: (tx: Tx) => Promise<T>): Promise<T | null> {
  return (await attempt(() => withService(null, fn))).data;
}

async function adminEmails(): Promise<string[]> {
  const rows = await serviceRead((tx) => tx.select({ email: profiles.email }).from(profiles).where(eq(profiles.role, "admin")));
  return (rows ?? []).map((r) => r.email).filter((e): e is string => !!e);
}

async function memberName(profileId: string): Promise<string> {
  const rows = await serviceRead((tx) =>
    tx
      .select({ full_name: profiles.full_name, display_name: profiles.display_name, email: profiles.email })
      .from(profiles)
      .where(eq(profiles.id, profileId))
      .limit(1),
  );
  const data = rows?.[0];
  return data?.full_name ?? data?.display_name ?? data?.email?.split("@")[0] ?? "";
}

/** A new link request: tell every admin. */
export function notifyAdminsOfRequest(input: { profileId: string; personId: string | null }): Promise<void> {
  return safely(async () => {
    let claimedPerson: string | null = null;
    const personId = input.personId;
    if (personId) {
      const rows = await serviceRead((tx) =>
        tx
          .select({
            given_en: people.given_en,
            given_ar: people.given_ar,
            family_name_en: people.family_name_en,
            family_name_ar: people.family_name_ar,
          })
          .from(people)
          .where(eq(people.id, personId))
          .limit(1),
      );
      const data = rows?.[0];
      claimedPerson = data ? getDisplayName(data, "en") : null;
    }
    await sendEmail(await adminEmails(), newRequestEmail({ memberName: await memberName(input.profileId), claimedPerson }));
  });
}

/** A new suggested relative: tell every admin. */
export function notifyAdminsOfSuggestion(input: {
  profileId: string;
  relativeName: string;
  relation: string;
}): Promise<void> {
  return safely(async () => {
    await sendEmail(
      await adminEmails(),
      newSuggestionEmail({
        memberName: await memberName(input.profileId),
        relativeName: input.relativeName,
        relation: input.relation,
      }),
    );
  });
}

/** "You're in!" to the member who was just let in. */
export function notifyMemberApproved(profileId: string, lang: "ar" | "en"): Promise<void> {
  return safely(async () => {
    const rows = await serviceRead((tx) =>
      tx
        .select({ email: profiles.email, full_name: profiles.full_name, display_name: profiles.display_name })
        .from(profiles)
        .where(eq(profiles.id, profileId))
        .limit(1),
    );
    const data = rows?.[0];
    if (!data?.email) return;
    await sendEmail([data.email], approvedEmail({ name: data.full_name ?? data.display_name, lang }));
  });
}
