import "server-only";
import { asc, eq, inArray } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { inSavepoint } from "@/lib/db/result";
import { postComments, postHearts, postMedia, postTags, posts } from "@/lib/db/schema";
import type { VideoProvider } from "@/lib/media/video";
import type { TimelinePost } from "./types";

const isProvider = (v: string | null): v is VideoProvider => v === "youtube" || v === "facebook" || v === "instagram";

/**
 * Everything on a person's timeline: posts on their profile plus posts on
 * other profiles they're tagged in, with photos, tags, hearts and comments.
 * `tx` is the member's own transaction (withUser), so RLS decides what they
 * see. `available` is false when the posts or tags can't be read (e.g. the
 * timeline tables don't exist), so the page can still render. Every read is a
 * savepoint: a failure leaves the caller's transaction usable, and a failed
 * detail read (photos, tags, hearts, comments) shows as none, as before.
 */
export async function loadTimeline(tx: Tx, personId: string, viewerId: string | null): Promise<{ available: boolean; posts: TimelinePost[] }> {
  const own = await inSavepoint(tx, (sp) => sp.select().from(posts).where(eq(posts.person_id, personId)));
  const tagged = await inSavepoint(tx, (sp) => sp.select({ post_id: postTags.post_id }).from(postTags).where(eq(postTags.person_id, personId)));
  if (own.error || tagged.error) return { available: false, posts: [] };

  const ownIds = new Set(own.data.map((p) => p.id));
  const extraIds = tagged.data.map((t) => t.post_id).filter((id) => !ownIds.has(id));
  const extra = extraIds.length ? await inSavepoint(tx, (sp) => sp.select().from(posts).where(inArray(posts.id, extraIds))) : { data: [] };
  const rows = [...own.data, ...(extra.data ?? [])];
  if (rows.length === 0) return { available: true, posts: [] };

  const ids = rows.map((p) => p.id);
  const media = await inSavepoint(tx, (sp) =>
    sp
      .select({ id: postMedia.id, post_id: postMedia.post_id, position: postMedia.position, width: postMedia.width, height: postMedia.height })
      .from(postMedia)
      .where(inArray(postMedia.post_id, ids))
      .orderBy(asc(postMedia.position)),
  );
  const tags = await inSavepoint(tx, (sp) =>
    sp.select({ post_id: postTags.post_id, person_id: postTags.person_id }).from(postTags).where(inArray(postTags.post_id, ids)),
  );
  const hearts = await inSavepoint(tx, (sp) =>
    sp.select({ post_id: postHearts.post_id, user_id: postHearts.user_id }).from(postHearts).where(inArray(postHearts.post_id, ids)),
  );
  const comments = await inSavepoint(tx, (sp) =>
    sp
      .select({
        id: postComments.id,
        post_id: postComments.post_id,
        author_id: postComments.author_id,
        author_name: postComments.author_name,
        body: postComments.body,
        created_at: postComments.created_at,
      })
      .from(postComments)
      .where(inArray(postComments.post_id, ids))
      .orderBy(asc(postComments.created_at)),
  );

  const group = <T extends { post_id: string }>(list: T[] | null) => {
    const m = new Map<string, T[]>();
    for (const x of list ?? []) m.set(x.post_id, [...(m.get(x.post_id) ?? []), x]);
    return m;
  };
  const mediaBy = group(media.data);
  const tagsBy = group(tags.data);
  const heartsBy = group(hearts.data);
  const commentsBy = group(comments.data);

  const timeline: TimelinePost[] = rows.map((p) => ({
    id: p.id,
    personId: p.person_id,
    authorId: p.author_id,
    authorName: p.author_name,
    title: p.title,
    body: p.body,
    dateValue: p.date_value,
    datePrecision: p.date_precision,
    location: p.location,
    video: isProvider(p.video_provider) && p.video_ref && p.video_url ? { provider: p.video_provider, ref: p.video_ref, url: p.video_url } : null,
    createdAt: p.created_at,
    edited: new Date(p.updated_at).getTime() - new Date(p.created_at).getTime() > 60_000,
    media: (mediaBy.get(p.id) ?? []).map((m) => ({ id: m.id, width: m.width, height: m.height })),
    tagIds: (tagsBy.get(p.id) ?? []).map((t) => t.person_id),
    hearts: (heartsBy.get(p.id) ?? []).length,
    hearted: !!viewerId && (heartsBy.get(p.id) ?? []).some((h) => h.user_id === viewerId),
    comments: (commentsBy.get(p.id) ?? []).map((c) => ({ id: c.id, authorId: c.author_id, authorName: c.author_name, body: c.body, createdAt: c.created_at })),
  }));
  return { available: true, posts: timeline };
}
