import "server-only";
import { asc, count, desc, eq, isNull } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { inSavepoint } from "@/lib/db/result";
import { linkRequests, people as peopleTable, profiles, relativeSuggestions } from "@/lib/db/schema";
import { buildPersonSummary, type PersonRow } from "./summary";
import { isPlaceholderEmail } from "@/lib/auth/pin-setup";
import { memberAuthStatus } from "./account-admin";
import { countWaiting, isApproved, needsAccessDecision } from "./approval";
import type {
  MemberAccount,
  MemberRole,
  MembersAdminData,
  MemberRow,
  PendingRequest,
  PersonSummary,
  SuggestionRow,
} from "./types";

/** The people columns buildPersonSummary() needs. */
const PERSON_SUMMARY_COLUMNS = {
  id: peopleTable.id,
  slug: peopleTable.slug,
  given_en: peopleTable.given_en,
  given_ar: peopleTable.given_ar,
  family_name_en: peopleTable.family_name_en,
  family_name_ar: peopleTable.family_name_ar,
  gender: peopleTable.gender,
  birth_date: peopleTable.birth_date,
  father_id: peopleTable.father_id,
  mother_id: peopleTable.mother_id,
  father_name_en: peopleTable.father_name_en,
  father_name_ar: peopleTable.father_name_ar,
} as const;

type ProfileRow = {
  id: string;
  display_name: string | null;
  full_name: string | null;
  email: string | null;
  date_of_birth: string | null;
  created_at: string;
  role: MemberRole;
  person_id: string | null;
  approved_at: string | null;
  is_super_admin: boolean;
  is_super_editor?: boolean | null;
  login_method: "email" | "pin";
  pin_must_change: boolean;
};

type AuthStatus = { email: string | null; email_confirmed_at: string | null };

function toAccount(p: ProfileRow, auth: AuthStatus | undefined): MemberAccount {
  // auth.users is the live address; profiles.email is a sign-up-time copy.
  // PIN accounts made at /join have only a placeholder address; never show it.
  // An email account that switched to a PIN keeps its real address: show that.
  const liveEmail = auth?.email ?? p.email;
  const email = p.login_method === "pin" && isPlaceholderEmail(liveEmail) ? null : liveEmail;
  return {
    id: p.id,
    fullName: p.full_name ?? p.display_name ?? email?.split("@")[0] ?? "—",
    email,
    emailConfirmed: auth ? auth.email_confirmed_at !== null : null,
    dateOfBirth: p.date_of_birth,
    createdAt: p.created_at,
    role: p.role,
    personId: p.person_id,
    approved: isApproved(p),
    isSuperAdmin: p.is_super_admin,
    superEditor: !!p.is_super_editor,
    loginMethod: p.login_method ?? "email",
    pinMustChange: !!p.pin_must_change,
  };
}

/**
 * Everything the /admin/members page renders. Caller must already be an admin;
 * `tx` is the admin's own transaction (withUser), so RLS applies as them. The
 * reads are sequential savepoints (a failed one gives the same empty value and
 * loadError as before, and leaves the caller's transaction usable); the auth
 * status runs in parallel on its own connection.
 */
export async function loadMembersAdminData(tx: Tx, viewerId: string): Promise<MembersAdminData> {
  // Admin-only SECURITY DEFINER function, read as the viewer. If it fails,
  // the page still works and simply shows no confirmation badges.
  const authPromise = memberAuthStatus(viewerId).then(
    (data) => ({ data, error: null }),
    (e: unknown) => ({ data: null, error: { message: e instanceof Error ? e.message : String(e) } }),
  );
  const profilesRes = await inSavepoint(tx, (sp) =>
    sp
      .select({
        id: profiles.id,
        display_name: profiles.display_name,
        full_name: profiles.full_name,
        email: profiles.email,
        date_of_birth: profiles.date_of_birth,
        created_at: profiles.created_at,
        role: profiles.role,
        person_id: profiles.person_id,
        approved_at: profiles.approved_at,
        is_super_admin: profiles.is_super_admin,
        is_super_editor: profiles.is_super_editor,
        login_method: profiles.login_method,
        pin_must_change: profiles.pin_must_change,
      })
      .from(profiles)
      .orderBy(desc(profiles.created_at)),
  );
  const requestsRes = await inSavepoint(tx, (sp) =>
    sp
      .select({
        id: linkRequests.id,
        profile_id: linkRequests.profile_id,
        person_id: linkRequests.person_id,
        parents_note: linkRequests.parents_note,
        created_at: linkRequests.created_at,
      })
      .from(linkRequests)
      .where(eq(linkRequests.status, "pending"))
      .orderBy(asc(linkRequests.created_at)),
  );
  const peopleRes = await inSavepoint(tx, (sp) =>
    sp.select(PERSON_SUMMARY_COLUMNS).from(peopleTable).where(isNull(peopleTable.deleted_at)).orderBy(asc(peopleTable.given_en)),
  );
  const suggestionsRes = await inSavepoint(tx, (sp) =>
    sp
      .select({
        id: relativeSuggestions.id,
        suggested_by: relativeSuggestions.suggested_by,
        name: relativeSuggestions.name,
        relation: relativeSuggestions.relation,
        note: relativeSuggestions.note,
        created_at: relativeSuggestions.created_at,
      })
      .from(relativeSuggestions)
      .where(eq(relativeSuggestions.status, "pending"))
      .orderBy(asc(relativeSuggestions.created_at)),
  );
  const authRes = await authPromise;

  const loadError = profilesRes.error?.message ?? requestsRes.error?.message ?? peopleRes.error?.message;
  const profileRows = (profilesRes.data ?? []) as ProfileRow[];
  const peopleRows = (peopleRes.data ?? []) as PersonRow[];

  const parents = new Map(peopleRows.map((p) => [p.id, { given_en: p.given_en, given_ar: p.given_ar }]));
  const people: PersonSummary[] = peopleRows.map((r) => buildPersonSummary(r, parents));
  const personById = new Map(people.map((p) => [p.id, p]));
  const authRows = (authRes.error ? [] : (authRes.data ?? [])) as Array<AuthStatus & { id: string }>;
  const authById = new Map<string, AuthStatus>(authRows.map((a) => [a.id, a]));
  const accountById = new Map(profileRows.map((p) => [p.id, toAccount(p, authById.get(p.id))]));

  const members: MemberRow[] = profileRows.map((p) => ({
    ...toAccount(p, authById.get(p.id)),
    person: p.person_id ? (personById.get(p.person_id) ?? null) : null,
  }));

  const pending: PendingRequest[] = [];
  for (const r of requestsRes.data ?? []) {
    const account = accountById.get(r.profile_id);
    if (!account) continue;
    const owner = r.person_id ? profileRows.find((p) => p.person_id === r.person_id) : undefined;
    pending.push({
      id: r.id,
      createdAt: r.created_at,
      parentsNote: r.parents_note,
      account,
      person: r.person_id ? (personById.get(r.person_id) ?? null) : null,
      personClaimedByOther: !!owner && owner.id !== r.profile_id,
    });
  }

  const pendingProfileIds = new Set(pending.map((p) => p.account.id));
  const waitingAccess = [...accountById.values()].filter((a) => needsAccessDecision(a, pendingProfileIds));

  // A suggestions table that isn't migrated yet must not take the page down.
  const suggestions: SuggestionRow[] = [];
  for (const s of suggestionsRes.error ? [] : (suggestionsRes.data ?? [])) {
    const by = accountById.get(s.suggested_by);
    if (!by) continue;
    suggestions.push({
      id: s.id,
      createdAt: s.created_at,
      name: s.name,
      relation: s.relation,
      note: s.note,
      suggestedBy: by,
    });
  }

  return { pending, waitingAccess, suggestions, members, people, loadError };
}

/** Number of requests waiting for review. Admin only; `tx` is the admin's own transaction. 0 on a database error. */
export async function countPendingLinkRequests(tx: Tx): Promise<number> {
  const { data } = await inSavepoint(tx, (sp) =>
    sp.select({ n: count() }).from(linkRequests).where(eq(linkRequests.status, "pending")),
  );
  return data?.[0]?.n ?? 0;
}

/**
 * Everything waiting for an admin, for the "Members" nav badge: pending link
 * requests, accounts nobody has let in yet (without double-counting those that
 * already have a request) and suggested relatives. Admin only; `tx` is the
 * admin's own transaction. Never throws; each read is a savepoint and a failed
 * one counts as nothing, as before.
 */
export async function countPendingMembers(tx: Tx): Promise<number> {
  try {
    const requests = await inSavepoint(tx, (sp) =>
      sp.select({ profile_id: linkRequests.profile_id }).from(linkRequests).where(eq(linkRequests.status, "pending")),
    );
    const unapproved = await inSavepoint(tx, (sp) =>
      sp.select({ id: profiles.id, role: profiles.role }).from(profiles).where(isNull(profiles.approved_at)),
    );
    const suggestions = await inSavepoint(tx, (sp) =>
      sp.select({ n: count() }).from(relativeSuggestions).where(eq(relativeSuggestions.status, "pending")),
    );
    return countWaiting({
      pendingRequestProfileIds: (requests.data ?? []).map((r) => r.profile_id),
      unapproved: (unapproved.data ?? []) as Array<{ id: string; role: MemberRole }>,
      pendingSuggestions: suggestions.error ? 0 : (suggestions.data[0]?.n ?? 0),
    });
  } catch {
    return 0;
  }
}
