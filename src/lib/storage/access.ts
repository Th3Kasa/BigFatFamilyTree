import "server-only";
import { sql } from "drizzle-orm";
import { withUser } from "@/lib/db/client";
import { isSafeStoragePath } from "./photo-path";
import { deleteObjects, presignGet, presignPut, type PresignPutInput, type StorageBucket } from "./r2";

// Who may read, upload and delete stored files: the six Supabase storage
// policies on storage.objects, ported to a server check. Every URL this module
// hands out is issued only AFTER the check passes, and the check runs inside
// withUser, so the same SQL helpers (is_approved, is_admin, can_edit_person)
// and the same RLS on public.profiles decide, exactly as when Supabase
// evaluated the policies as the signed-in member. Anything not listed is denied.
//
// The final policies (latest definition of each):
//   photos_approved_read  (20260522000019)  select: is_approved()
//   audio_approved_read   (20260522000019)  select: is_approved()
//   photos_editor_insert  (20260601000031)  insert: is_approved()
//       and the member's profile role is admin or editor
//       and (the name has no folder
//            or its first folder is a lower-case uuid the member can_edit_person())
//   photos_editor_delete  (20260601000031)  delete: is_approved()
//       and (is_admin() or the first folder is a lower-case uuid the member can_edit_person())
//   audio_editor_insert   (20260522000023)  insert: is_approved() and role admin or editor
//   audio_editor_delete   (20260522000023)  delete: is_approved() and role admin or editor
//
// storage.foldername(name) was the name split on "/" without its last part;
// folderOf() below is the same.

export type StorageAction = "read" | "write" | "delete";

/** What the database says about the member, for one object. */
export type AccessFacts = {
  /** public.is_approved() */
  approved: boolean;
  /** exists (select 1 from public.profiles where id = auth.uid() and role in ('admin', 'editor')) */
  editorRole: boolean;
  /** public.is_admin() */
  admin: boolean;
  /** public.can_edit_person(<first folder>), false when there is no uuid folder */
  canEditFolder: boolean;
};

// The policies match this with Postgres `~`, which is case-sensitive.
const FOLDER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** storage.foldername(name): the folders of an object name, without the file. */
export function folderOf(name: string): string[] {
  return name.split("/").slice(0, -1);
}

/** The person whose folder an object is in (its first folder, when that is a lower-case uuid), or null. */
export function folderPersonId(name: string): string | null {
  const first = folderOf(name)[0];
  return first !== undefined && FOLDER_UUID_RE.test(first) ? first : null;
}

/** The old policy decision for one object, from the facts. Pure: deny unless a policy allows. */
export function policyAllows(bucket: StorageBucket, action: StorageAction, name: string, f: AccessFacts): boolean {
  if (!isSafeStoragePath(name) || !f.approved) return false;
  const inEditableFolder = folderPersonId(name) !== null && f.canEditFolder;
  if (bucket === "photos") {
    if (action === "read") return true;
    if (action === "write") return f.editorRole && (folderOf(name).length === 0 || inEditableFolder);
    if (action === "delete") return f.admin || inEditableFolder;
    return false;
  }
  if (bucket === "audio") {
    if (action === "read") return true;
    if (action === "write" || action === "delete") return f.editorRole;
    return false;
  }
  return false;
}

const DENY: AccessFacts = { approved: false, editorRole: false, admin: false, canEditFolder: false };

/** Read the facts for `name` as the member (RLS and the SQL helpers apply). */
export async function loadAccessFacts(userId: string, name: string): Promise<AccessFacts> {
  const folder = folderPersonId(name);
  return withUser(userId, async (tx) => {
    const res = await tx.execute(sql`
      select
        coalesce(public.is_approved(), false) as approved,
        exists (select 1 from public.profiles where id = auth.uid() and role in ('admin', 'editor')) as editor_role,
        coalesce(public.is_admin(), false) as admin,
        coalesce(public.can_edit_person(${folder}::uuid), false) as can_edit_folder
    `);
    const row = (res.rows as Record<string, unknown>[])[0];
    if (!row) return DENY;
    return {
      approved: row.approved === true,
      editorRole: row.editor_role === true,
      admin: row.admin === true,
      canEditFolder: row.can_edit_folder === true,
    };
  });
}

/** May the signed-in member `userId` do `action` on object `name` in `bucket`? Deny on any doubt. */
export async function canAccessObject(userId: string, bucket: StorageBucket, action: StorageAction, name: string): Promise<boolean> {
  if (!isSafeStoragePath(name)) return false;
  const facts = await loadAccessFacts(userId, name);
  return policyAllows(bucket, action, name, facts);
}

/** A download URL (5 minutes at most) for a member allowed to read the object; null otherwise. */
export async function authorizedReadUrl(userId: string, bucket: StorageBucket, name: string, ttlSeconds?: number): Promise<string | null> {
  if (!(await canAccessObject(userId, bucket, "read", name))) return null;
  return presignGet(bucket, name, ttlSeconds);
}

/** An upload URL (5 minutes at most, type and size signed) for a member allowed to write the object; null otherwise. */
export async function authorizedUploadUrl(
  userId: string,
  bucket: StorageBucket,
  name: string,
  input: PresignPutInput,
  ttlSeconds?: number,
): Promise<string | null> {
  if (!(await canAccessObject(userId, bucket, "write", name))) return null;
  return presignPut(bucket, name, input, ttlSeconds);
}

/**
 * Delete objects the member may delete. Returns false (and deletes nothing)
 * if any one of them is not theirs to delete, or if R2 refused any.
 */
export async function authorizedDelete(userId: string, bucket: StorageBucket, names: readonly string[]): Promise<boolean> {
  const unique = [...new Set(names)];
  if (unique.length === 0) return true;
  for (const name of unique) {
    if (!(await canAccessObject(userId, bucket, "delete", name))) return false;
  }
  return (await deleteObjects(bucket, unique)).length === 0;
}
