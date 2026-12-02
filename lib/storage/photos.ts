import "server-only";
import { signPhotoValues, signRowPhotos } from "./sign";

// Photo links are plain /api/photo addresses now (lib/storage/sign.ts): no
// storage client is needed to make them. The first argument is kept, and
// ignored, so callers don't change while they move off Supabase.
type Client = unknown;

/**
 * The link for one stored photo value (a bucket path or a legacy public
 * URL), or null. Prefer withSignedPhotos() when a page shows many.
 */
export async function getPhotoUrl(supabase: Client, value: string | null | undefined): Promise<string | null> {
  const v = (value ?? "").trim();
  if (!v) return null;
  return (await signPhotoValues(supabase, [v])).get(v) ?? null;
}

/**
 * Turn every photo for a page's rows into its link, keeping the same
 * `photo_url` field, so components receive a ready-to-render URL and need no
 * changes. Do this where the data is loaded (server pages and loaders).
 */
export function withSignedPhotos<T extends { photo_url?: string | null }>(
  supabase: Client,
  rows: ReadonlyArray<T>,
): Promise<T[]> {
  return signRowPhotos(supabase, rows);
}
