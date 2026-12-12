import "server-only";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "@/lib/env";
import {
  AUDIO_TYPES,
  MAX_AUDIO_BYTES,
  MAX_PROFILE_PHOTO_BYTES,
  MAX_STORAGE_URL_TTL_SECONDS,
  PHOTO_TYPES,
} from "@/lib/media/limits";
import { isSafeStoragePath } from "./photo-path";

// Cloudflare R2 (S3 API) for the files that used to live in Supabase Storage.
// Server-only: the access keys never reach the browser.
//
// One private R2 bucket (R2_BUCKET) holds every old Supabase bucket as a key
// prefix: the object `photos/<uuid>/x.jpg` is Supabase bucket `photos`, object
// `<uuid>/x.jpg`. The database keeps storing the object name without the
// bucket, unchanged (scripts/migrate/copy-storage-to-r2.mjs copied them that way).
//
// Nothing here decides WHO may read or write: src/lib/storage/access.ts runs the
// member's permission check first and is the only caller that hands a URL to a
// browser. URLs issued here live 5 minutes at most, and an upload URL fixes
// the content type and exact size, so the browser can't change either.

export const STORAGE_BUCKETS = ["photos", "audio"] as const;
export type StorageBucket = (typeof STORAGE_BUCKETS)[number];

/** What each old Supabase bucket accepted (its allowed_mime_types and file_size_limit). */
export const BUCKET_RULES: Record<StorageBucket, { types: readonly string[]; maxBytes: number }> = {
  photos: { types: PHOTO_TYPES, maxBytes: MAX_PROFILE_PHOTO_BYTES },
  audio: { types: AUDIO_TYPES, maxBytes: MAX_AUDIO_BYTES },
};

export class StorageInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageInputError";
  }
}

export function isStorageBucket(v: unknown): v is StorageBucket {
  return typeof v === "string" && (STORAGE_BUCKETS as readonly string[]).includes(v);
}

/** The R2 key for object `name` in old bucket `bucket`. Throws on an unknown bucket or an unsafe name. */
export function objectKey(bucket: StorageBucket, name: string): string {
  if (!isStorageBucket(bucket)) throw new StorageInputError("Unknown storage bucket.");
  if (typeof name !== "string" || !isSafeStoragePath(name)) throw new StorageInputError("Invalid object name.");
  return `${bucket}/${name}`;
}

/** A URL lifetime in whole seconds, never more than 5 minutes. */
export function urlTtl(seconds: number = MAX_STORAGE_URL_TTL_SECONDS): number {
  if (!Number.isFinite(seconds) || seconds < 1) throw new StorageInputError("A URL lifetime must be at least one second.");
  return Math.min(Math.floor(seconds), MAX_STORAGE_URL_TTL_SECONDS);
}

let client: S3Client | null = null;

function r2(): S3Client {
  if (client) return client;
  const e = env();
  client = new S3Client({
    region: "auto",
    endpoint: `https://${e.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: e.R2_ACCESS_KEY_ID, secretAccessKey: e.R2_SECRET_ACCESS_KEY },
    // R2 doesn't use the SDK's default CRC32 checksums, and on a presigned
    // PUT they would be signed for an empty body and break every upload.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return client;
}

function bucketName(): string {
  return env().R2_BUCKET;
}

/** A download URL for one object, valid for `ttlSeconds` (5 minutes at most). Call only after the access check. */
export async function presignGet(bucket: StorageBucket, name: string, ttlSeconds?: number): Promise<string> {
  const Key = objectKey(bucket, name);
  return getSignedUrl(r2(), new GetObjectCommand({ Bucket: bucketName(), Key }), { expiresIn: urlTtl(ttlSeconds) });
}

export type PresignPutInput = {
  /** The MIME type the browser must send; must be one the bucket accepts. */
  contentType: string;
  /** The file's exact size in bytes; signed, so a different body is refused by R2. */
  contentLength: number;
  /** A tighter cap than the bucket's own limit, if the caller has one. */
  maxBytes?: number;
};

/**
 * An upload URL for one object, valid for `ttlSeconds` (5 minutes at most).
 * Content-Type and Content-Length are part of the signature: the browser must
 * PUT exactly `contentLength` bytes with exactly `contentType`, or R2 refuses.
 * Call only after the access check.
 */
export async function presignPut(bucket: StorageBucket, name: string, input: PresignPutInput, ttlSeconds?: number): Promise<string> {
  const Key = objectKey(bucket, name);
  const rules = BUCKET_RULES[bucket];
  if (!rules.types.includes(input.contentType)) throw new StorageInputError("That file type isn't allowed here.");
  const limit = Math.min(rules.maxBytes, input.maxBytes ?? rules.maxBytes);
  if (!Number.isSafeInteger(input.contentLength) || input.contentLength < 1 || input.contentLength > limit) {
    throw new StorageInputError("That file is too large or empty.");
  }
  const command = new PutObjectCommand({
    Bucket: bucketName(),
    Key,
    ContentType: input.contentType,
    ContentLength: input.contentLength,
  });
  return getSignedUrl(r2(), command, {
    expiresIn: urlTtl(ttlSeconds),
    signableHeaders: new Set(["content-type", "content-length"]),
  });
}

export type ObjectInfo = { contentLength: number; contentType: string | null };

function isNotFound(e: unknown): boolean {
  return (
    e instanceof S3ServiceException &&
    (e.name === "NotFound" || e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404)
  );
}

/** Size and type of one object, or null when it doesn't exist. */
export async function headObject(bucket: StorageBucket, name: string): Promise<ObjectInfo | null> {
  const Key = objectKey(bucket, name);
  try {
    const out = await r2().send(new HeadObjectCommand({ Bucket: bucketName(), Key }));
    return { contentLength: out.ContentLength ?? 0, contentType: out.ContentType ?? null };
  } catch (e) {
    if (isNotFound(e)) return null;
    throw e;
  }
}

/**
 * The bytes of one object (or of its first `range.bytes` bytes), or null when
 * it doesn't exist. Refuses objects larger than the bucket's limit so a
 * stray huge file can't exhaust the server's memory.
 */
export async function getObject(
  bucket: StorageBucket,
  name: string,
  range?: { bytes: number },
): Promise<{ bytes: Uint8Array; contentType: string | null } | null> {
  const Key = objectKey(bucket, name);
  const Range = range ? `bytes=0-${Math.max(0, Math.floor(range.bytes) - 1)}` : undefined;
  try {
    const out = await r2().send(new GetObjectCommand({ Bucket: bucketName(), Key, Range }));
    if (!out.Body) return null;
    if (!range && (out.ContentLength ?? 0) > BUCKET_RULES[bucket].maxBytes) {
      out.Body.transformToWebStream().cancel().catch(() => {});
      throw new StorageInputError("Stored object is larger than the bucket allows.");
    }
    return { bytes: await out.Body.transformToByteArray(), contentType: out.ContentType ?? null };
  } catch (e) {
    if (isNotFound(e)) return null;
    throw e;
  }
}

/** Delete objects (missing ones count as deleted). Returns the names R2 failed to delete. */
export async function deleteObjects(bucket: StorageBucket, names: readonly string[]): Promise<string[]> {
  const keys = [...new Set(names)].map((n) => ({ name: n, Key: objectKey(bucket, n) }));
  const failed: string[] = [];
  for (let i = 0; i < keys.length; i += 1000) {
    const batch = keys.slice(i, i + 1000);
    const out = await r2().send(
      new DeleteObjectsCommand({
        Bucket: bucketName(),
        Delete: { Objects: batch.map(({ Key }) => ({ Key })), Quiet: true },
      }),
    );
    for (const err of out.Errors ?? []) {
      const hit = batch.find((b) => b.Key === err.Key);
      if (hit) failed.push(hit.name);
    }
  }
  return failed;
}

/** Tests only: forget the cached client (after changing the mocked env). */
export function resetR2ClientForTests(): void {
  client = null;
}
