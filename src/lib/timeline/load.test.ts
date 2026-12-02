import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { pgFailure, scriptedTx } from "@/tests/stubs/fake-tx";
import { loadTimeline } from "./load";

const dialect = new PgDialect();
const render = (q: unknown) => dialect.sqlToQuery(q as SQL);

const ME = "11111111-1111-4111-8111-111111111111";
const PERSON = "22222222-2222-4222-8222-222222222222";

const post = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  person_id: PERSON,
  author_id: ME,
  author_name: "Omar",
  title: null,
  body: "Hello",
  date_value: "1990-01-01",
  date_precision: "year",
  location: null,
  video_provider: null,
  video_ref: null,
  video_url: null,
  created_at: "2026-01-01T00:00:00+00:00",
  updated_at: "2026-01-01T00:00:30+00:00",
  deleted_at: null,
  deleted_by: null,
  ...extra,
});

describe("loadTimeline", () => {
  it("is unavailable (not an error) when posts or tags can't be read", async () => {
    expect(await loadTimeline(scriptedTx({ render, reads: { posts: [pgFailure()] } }).tx, PERSON, ME)).toEqual({ available: false, posts: [] });
    expect(await loadTimeline(scriptedTx({ render, reads: { posts: [[]], post_tags: [pgFailure()] } }).tx, PERSON, ME)).toEqual({
      available: false,
      posts: [],
    });
  });

  it("own posts plus posts the person is tagged in, with photos, tags, hearts and comments", async () => {
    const t = scriptedTx({
      render,
      reads: {
        posts: [[post("a")], [post("b", { person_id: "other", updated_at: "2026-01-01T00:05:00+00:00" })]],
        post_tags: [[{ post_id: "a" }, { post_id: "b" }], [{ post_id: "b", person_id: PERSON }]],
        post_media: [[{ id: "m1", post_id: "a", position: 0, width: 10, height: 20 }]],
        post_hearts: [[{ post_id: "a", user_id: ME }, { post_id: "b", user_id: "x" }]],
        post_comments: [[{ id: "c1", post_id: "b", author_id: "x", author_name: "Mona", body: "Hi", created_at: "2026-01-02T00:00:00+00:00" }]],
      },
    });
    const r = await loadTimeline(t.tx, PERSON, ME);
    expect(r.available).toBe(true);
    expect(r.posts.map((p) => [p.id, p.hearts, p.hearted, p.edited, p.media.length, p.tagIds, p.comments.length])).toEqual([
      ["a", 1, true, false, 1, [], 0],
      ["b", 1, false, true, 0, [PERSON], 1],
    ]);
    expect(t.reads).toEqual(["posts", "post_tags", "posts", "post_media", "post_tags", "post_hearts", "post_comments"]);
    expect(t.savepoints.count).toBe(7);
  });

  it("a failed detail read shows as none, not as a broken timeline", async () => {
    const t = scriptedTx({
      render,
      reads: { posts: [[post("a")]], post_tags: [[], pgFailure()], post_media: [pgFailure()], post_hearts: [pgFailure()], post_comments: [pgFailure()] },
    });
    const r = await loadTimeline(t.tx, PERSON, null);
    expect(r.available).toBe(true);
    expect(r.posts[0]).toMatchObject({ id: "a", media: [], tagIds: [], hearts: 0, hearted: false, comments: [] });
  });
});
