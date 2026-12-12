import "server-only";
import { sql } from "drizzle-orm";
import { attempt } from "@/lib/db/result";
import { withService } from "@/lib/db/service";
import { trashFile } from "./client";

export type BinResult = {
  /** Photos moved to the Drive bin this run. */
  binned: number;
  /** Photos of deleted posts still in the folder (Drive unreachable, or more than this run's limit). */
  remaining: number;
  /** False when the tracking column doesn't exist yet (migration 34 not applied). */
  available: boolean;
};

type Row = { id: string; drive_original_id: string; drive_display_id: string; total: number };

// post_media.drive_trashed_at comes from migration 34, which the live database
// may not have yet; it is deliberately absent from src/lib/db/schema.ts, so these
// two statements name it in plain SQL. Without it they fail with 42703, which
// reads as "not available", exactly as the old PostgREST error did.

/**
 * Photos of deleted posts that are still in the family folder, and how many
 * there are in all. Server-only: deleted posts are hidden from members by RLS,
 * so this reads with the service role.
 */
async function pending(limit: number): Promise<{ rows: Row[]; count: number } | null> {
  const { data, error } = await attempt(() =>
    withService(null, (tx) =>
      tx.execute<Row>(sql`
        select pm.id, pm.drive_original_id, pm.drive_display_id, count(*) over ()::int as total
        from public.post_media pm
        join public.posts p on p.id = pm.post_id
        where p.deleted_at is not null and pm.drive_trashed_at is null
        limit ${limit}`),
    ),
  );
  if (error) return null;
  return { rows: data.rows, count: data.rows[0]?.total ?? 0 };
}

/** How many photos of deleted posts are still in the folder (null if not trackable yet). */
export async function countDeletedPostPhotos(): Promise<number | null> {
  const p = await pending(1);
  return p ? p.count : null;
}

/**
 * Move the photos of deleted posts (original and timeline copy) to the Drive
 * bin and record it. Safe to run any time and as often as needed: each photo
 * is binned once, and anything Drive couldn't take is retried next run. Each
 * record is its own short transaction, never held open across a Drive call.
 */
export async function binDeletedPostPhotos(limit = 50): Promise<BinResult> {
  const p = await pending(limit);
  if (!p) return { binned: 0, remaining: 0, available: false };
  let binned = 0;
  for (const row of p.rows) {
    const [a, b] = await Promise.all([trashFile(row.drive_original_id), trashFile(row.drive_display_id)]);
    if (!a || !b) continue;
    const { error } = await attempt(() =>
      withService(null, (tx) => tx.execute(sql`update public.post_media set drive_trashed_at = now() where id = ${row.id}::uuid`)),
    );
    if (!error) binned++;
  }
  return { binned, remaining: Math.max(0, p.count - binned), available: true };
}
