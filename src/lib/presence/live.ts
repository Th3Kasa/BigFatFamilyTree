import "server-only";
import { inArray } from "drizzle-orm";
import { withUser } from "@/lib/db/client";
import { errorMessage } from "@/lib/db/errors";
import { profiles } from "@/lib/db/schema";
import type { AdminContext } from "@/lib/members/auth";
import { listActive } from "@/lib/presence/store";

export type LiveMember = {
  userId: string;
  name: string;
  lastSeen: number;
  path: string | null;
  isYou: boolean;
};

export type LiveSnapshot = { now: number; members: LiveMember[] };

/**
 * Signed-in members active in the live window, with their names. Admins only:
 * the caller passes the context from getAdminContext(), and the names are read
 * as that admin (withUser), so profiles RLS applies as well.
 * Throws if the presence store or the database is unreachable.
 */
export async function loadLiveSnapshot(ctx: AdminContext, now = Date.now()): Promise<LiveSnapshot> {
  const entries = await listActive(now);
  if (entries.length === 0) return { now, members: [] };

  let rows: Array<{ id: string; full_name: string | null; display_name: string | null }>;
  try {
    rows = await withUser(ctx.userId, (tx) =>
      tx
        .select({ id: profiles.id, full_name: profiles.full_name, display_name: profiles.display_name })
        .from(profiles)
        .where(
          inArray(
            profiles.id,
            entries.map((e) => e.userId),
          ),
        ),
    );
  } catch (e) {
    throw new Error(`profiles lookup failed: ${errorMessage(e)}`);
  }

  const names = new Map(rows.map((p) => [p.id, p.full_name ?? p.display_name ?? null]));
  // An id with no profile row (account since deleted) is not shown.
  const members = entries
    .filter((e) => names.has(e.userId))
    .map((e) => ({
      userId: e.userId,
      name: names.get(e.userId)?.trim() || "—",
      lastSeen: e.lastSeen,
      path: e.path,
      isYou: e.userId === ctx.userId,
    }));
  return { now, members };
}
