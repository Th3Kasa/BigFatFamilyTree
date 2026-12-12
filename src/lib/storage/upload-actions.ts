"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { isPhotoType, MAX_PROFILE_PHOTO_BYTES, megabytes, sniffMatches, type PhotoType } from "@/lib/media/limits";
import { checkLimitStrict } from "@/lib/ratelimit";
import { authorizedUploadUrl, canAccessObject } from "./access";
import { isSafeStoragePath } from "./photo-path";
import { getObject, headObject } from "./r2";
import { errorMessage } from "@/lib/db/errors";

// Profile photo uploads, browser -> R2 directly (replaces supabase-js uploads
// to the `photos` bucket):
//
//   1. startPhotoUpload: the server checks the member may write there (the old
//      photos_editor_insert policy), picks the object name itself, and returns
//      an upload URL that lives 5 minutes and fixes the content type and the
//      exact size.
//   2. The browser PUTs the file to that URL (src/lib/media/upload-client.ts).
//   3. finishPhotoUpload: the server checks the object really landed with an
//      allowed type and size, and that its first bytes are that image type.
//
// The browser's claims (type, size) are only used to sign the URL; R2 refuses
// a body that doesn't match them, and step 3 checks what was actually stored.

export type StartPhotoUploadResult = { ok: true; path: string; uploadUrl: string } | { ok: false; error: string };
export type FinishPhotoUploadResult = { ok: true } | { ok: false; error: string };

const EXT: Record<PhotoType, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

const NOT_A_PHOTO = "That file isn't a photo we can use (JPEG, PNG, WebP or GIF).";
const TOO_LARGE = `That photo is too large (${megabytes(MAX_PROFILE_PHOTO_BYTES)} at most).`;
const SIGN_IN = "Please sign in.";
const NOT_ALLOWED = "You can't change this photo.";
const FAILED = "Upload failed. Please try again.";
const PAUSED = "Uploads are paused for a moment. Please try again shortly.";
const TOO_MANY = "That's a lot of photo uploads for one hour. Please try again later.";

const startInput = z.object({
  personId: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
    .transform((v) => v.toLowerCase())
    .nullish(),
  contentType: z.string().max(100),
  size: z.number(),
});

/**
 * Ask for an upload URL for one profile photo. With `personId` the photo goes
 * in that person's folder (<personId>/<random>.<ext>, the inline avatar
 * upload); without, at the bucket root (<random>.<ext>, person forms that save
 * the path with the person).
 */
export async function startPhotoUpload(input: { personId?: string | null; contentType: string; size: number }): Promise<StartPhotoUploadResult> {
  const parsed = startInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: FAILED };
  const { personId, contentType, size } = parsed.data;
  if (!isPhotoType(contentType)) return { ok: false, error: NOT_A_PHOTO };
  if (!Number.isSafeInteger(size) || size < 1) return { ok: false, error: NOT_A_PHOTO };
  if (size > MAX_PROFILE_PHOTO_BYTES) return { ok: false, error: TOO_LARGE };

  const user = await getSessionUser();
  if (!user) return { ok: false, error: SIGN_IN };

  // Per member, before anything is signed; a refused or denied try still
  // counts. Fails closed like the timeline uploads: no counter, no URL.
  const limit = await checkLimitStrict("photoUpload", user.id);
  if (limit.unavailable) return { ok: false, error: PAUSED };
  if (!limit.success) return { ok: false, error: TOO_MANY };

  const file = `${randomUUID()}.${EXT[contentType]}`;
  const path = personId ? `${personId}/${file}` : file;
  try {
    const uploadUrl = await authorizedUploadUrl(user.id, "photos", path, { contentType, contentLength: size });
    if (!uploadUrl) return { ok: false, error: NOT_ALLOWED };
    return { ok: true, path, uploadUrl };
  } catch (e) {
    console.error("[photos] could not start an upload:", errorMessage(e));
    return { ok: false, error: FAILED };
  }
}

/**
 * Confirm an upload: the object exists, is an allowed image type within the
 * size limit, and starts with that type's signature bytes. Only for objects
 * the member may write (so it can't be used to probe other files). A rejected
 * file is left unreferenced, as failed uploads always were; nothing here deletes.
 */
export async function finishPhotoUpload(path: string): Promise<FinishPhotoUploadResult> {
  if (typeof path !== "string" || !isSafeStoragePath(path)) return { ok: false, error: FAILED };
  const user = await getSessionUser();
  if (!user) return { ok: false, error: SIGN_IN };
  try {
    if (!(await canAccessObject(user.id, "photos", "write", path))) return { ok: false, error: NOT_ALLOWED };
    const info = await headObject("photos", path);
    if (!info) return { ok: false, error: FAILED };
    if (info.contentLength > MAX_PROFILE_PHOTO_BYTES) return { ok: false, error: TOO_LARGE };
    const type = info.contentType ?? "";
    if (info.contentLength < 1 || !isPhotoType(type)) return { ok: false, error: NOT_A_PHOTO };
    const head = await getObject("photos", path, { bytes: 16 });
    if (!head || !sniffMatches(type, head.bytes)) return { ok: false, error: NOT_A_PHOTO };
    return { ok: true };
  } catch (e) {
    console.error("[photos] could not confirm an upload:", errorMessage(e));
    return { ok: false, error: FAILED };
  }
}
