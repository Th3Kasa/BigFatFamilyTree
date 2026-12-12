import "server-only";
import { signPhotoValues, signRowPhotos } from "./sign";

// Photo links are plain /api/photo addresses now (src/lib/storage/sign.ts): no
// storage client is needed to make them. The first argument (once the
// Supabase client) is kept, and ignored, so the existing call sites stay as
// they are.
type Unused = unknown;

/**
 * The link for one stored photo value (a bucket path or a legacy public
 * URL), or null. Prefer withSignedPhotos() when a page shows many.
 */
export async function getPhotoUrl(_unused: Unused, value: string | null | undefined): Promise<string | null> {
  const v = (value ?? "").trim();
  if (!v) return null;
  return (await signPhotoValues(null, [v])).get(v) ?? null;
}

/**
 * Turn every photo for a page's rows into its link, keeping the same
 * `photo_url` field, so components receive a ready-to-render URL and need no
 * changes. Do this where the data is loaded (server pages and loaders).
 */
export function withSignedPhotos<T extends { photo_url?: string | null }>(
  _unused: Unused,
  rows: ReadonlyArray<T>,
): Promise<T[]> {
  return signRowPhotos(null, rows);
}
