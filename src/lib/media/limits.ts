// Upload limits for timeline photos, shared by the browser and the server.
// The database repeats them as CHECK constraints (post_media, media_uploads).

/** Photos in one post. */
export const MAX_PHOTOS_PER_POST = 5;
/** Full-quality original, as taken. */
export const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
/** The smaller copy shown on the timeline (made in the browser). */
export const MAX_DISPLAY_BYTES = 2 * 1024 * 1024;
/**
 * Photo bytes one member may upload in 24 hours, and the whole family together.
 * The photos land in the owner's Google Drive (5 TB): generous for real use,
 * but a runaway (or hostile) uploader still can't fill it.
 */
export const MAX_UPLOAD_BYTES_PER_DAY = 5 * 1024 * 1024 * 1024;
export const MAX_FAMILY_UPLOAD_BYTES_PER_DAY = 50 * 1024 * 1024 * 1024;
/** The daily budgets are counted in whole megabytes (every upload costs at least one). */
export const UPLOAD_BUDGET_UNIT = 1024 * 1024;
/** A finished upload must be posted within this long, so the bin sweep below can never race a post. */
export const POSTABLE_UPLOAD_MS = 20 * 60 * 60 * 1000;
/** Uploads never posted are binned from Drive after this long (the upload itself expires after 6 hours). */
export const ABANDONED_UPLOAD_MS = 24 * 60 * 60 * 1000;
/** An abandoned upload Drive keeps refusing to bin is forgotten after this long, so it can't block the sweep. */
export const GIVE_UP_UPLOAD_MS = 7 * 24 * 60 * 60 * 1000;

/** Long edge of the timeline copy, in pixels. */
export const DISPLAY_LONG_EDGE = 1600;
/**
 * Upload chunk size: under the host's 4.5 MB request limit and a multiple of
 * 256 KiB, as Google Drive's resumable uploads require for all but the last chunk.
 */
export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];

export const isPhotoType = (t: string): t is PhotoType => (PHOTO_TYPES as readonly string[]).includes(t);

// Profile photos and audio live in Cloudflare R2 (src/lib/storage/r2.ts). These
// are the limits the old Supabase buckets enforced (file_size_limit and
// allowed_mime_types in supabase/migrations/2026051900001{1,2}_storage_*.sql);
// the server now signs them into every upload URL.

/** One profile photo (the `photos` bucket allowed 5 MB). */
export const MAX_PROFILE_PHOTO_BYTES = 5 * 1024 * 1024;
/** One audio file (the `audio` bucket allowed 50 MB). */
export const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
export const AUDIO_TYPES = ["audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav", "audio/webm", "audio/aac"] as const;
export type AudioType = (typeof AUDIO_TYPES)[number];
/** How long an upload or download URL for R2 may live, in seconds (5 minutes at most). */
export const MAX_STORAGE_URL_TTL_SECONDS = 300;

/** "15 MB" */
export const megabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

/** "5 GB" */
export const gigabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024 * 1024))} GB`;

/**
 * Does the start of a file really look like the image type it claims? Checked
 * on the first uploaded chunk so a renamed file can't slip through.
 */
export function sniffMatches(mime: PhotoType, head: Uint8Array): boolean {
  const at = (i: number, ...bytes: number[]) => bytes.every((b, k) => head[i + k] === b);
  switch (mime) {
    case "image/jpeg":
      return at(0, 0xff, 0xd8, 0xff);
    case "image/png":
      return at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/gif":
      return at(0, 0x47, 0x49, 0x46, 0x38);
    case "image/webp":
      return at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50);
  }
}
