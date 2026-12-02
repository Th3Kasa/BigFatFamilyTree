// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest";
import { fakeDb, pgError, type FakeDb, type FakeOptions, type Row } from "@/tests/stubs/fake-tables";

const h = vi.hoisted(() => ({
  userId: null as string | null,
  db: null as unknown as FakeDb,
  serviceActors: [] as (string | null)[],
}));

vi.mock("drizzle-orm", async (orig) => ({ ...(await orig()), ...(await import("@/tests/stubs/fake-tables")).predicates }));
vi.mock("@/lib/db/member", async () => {
  const { fakeMember } = await import("@/tests/stubs/fake-tables");
  return { memberDb: async () => fakeMember(h.userId, h.db.tx) };
});
vi.mock("@/lib/db/service", () => ({
  withService: async (actor: string | null, fn: (tx: unknown) => Promise<unknown>) => {
    h.serviceActors.push(actor);
    return fn(h.db.tx);
  },
}));
const getViewer = vi.fn();
vi.mock("@/lib/timeline/viewer", () => ({ getViewer: (tx: unknown) => getViewer(tx) }));
vi.mock("@/lib/ratelimit", () => ({ checkLimitStrict: vi.fn(), refundLimit: vi.fn(), checkLimit: vi.fn(async () => ({ success: true })) }));
const trashFile = vi.fn(async (_id: string) => true);
vi.mock("@/lib/drive/client", () => ({
  DriveError: class DriveError extends Error {},
  ensureFolder: vi.fn(),
  safeFileName: (s: string) => s,
  startUpload: vi.fn(),
  trashFile: (id: string) => trashFile(id),
}));
const binDeletedPostPhotos = vi.fn(async () => ({ available: true, remaining: 0 }));
vi.mock("@/lib/drive/bin", () => ({ binDeletedPostPhotos: () => binDeletedPostPhotos() }));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
const afterCallbacks: (() => unknown)[] = [];
vi.mock("next/server", () => ({ after: (fn: () => unknown) => afterCallbacks.push(fn) }));

const { addComment, createPost, deleteComment, deletePost, discardUploads, removeTag, setHeart, updatePost } = await import("./timeline");

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const PERSON = "22222222-2222-4222-8222-222222222222";
const AUNT = "55555555-5555-4555-8555-555555555555";
const GONE = "66666666-6666-4666-8666-666666666666";
const POST = "77777777-7777-4777-8777-777777777777";
const UP_O = "33333333-3333-4333-8333-333333333333";
const UP_D = "44444444-4444-4444-8444-444444444444";
const now = () => new Date().toISOString();

function seed(opts: FakeOptions = {}, extra: Record<string, Row[]> = {}) {
  h.db = fakeDb(
    {
      people: [
        { id: PERSON, deleted_at: null },
        { id: AUNT, deleted_at: null },
        { id: GONE, deleted_at: now() },
      ],
      media_uploads: [
        { id: UP_O, user_id: ME, variant: "original", mime: "image/png", expected_bytes: 2048, drive_file_id: "drvO", created_at: now() },
        { id: UP_D, user_id: ME, variant: "display", mime: "image/jpeg", expected_bytes: 512, drive_file_id: "drvD", created_at: now() },
      ],
      posts: [],
      post_tags: [],
      post_hearts: [],
      post_comments: [],
      ...extra,
    },
    // post_tags and post_hearts have composite keys, no id.
    { defaults: (t, n) => (t === "post_tags" || t === "post_hearts" ? {} : { id: `${t}-${n}` }), ...opts },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  afterCallbacks.length = 0;
  h.userId = ME;
  h.serviceActors = [];
  getViewer.mockResolvedValue({ approved: true, userId: ME, name: "Nadia", isAdmin: false, personId: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
  seed();
});

describe("createPost", () => {
  const withPhoto = { personId: PERSON, body: "At the beach", photos: [{ original: UP_O, display: UP_D, width: 800, height: 600 }] };

  test("posts as the member, attaches the uploaded photos, forgets the uploads and tags real people only", async () => {
    const res = await createPost({ ...withPhoto, tagIds: [AUNT, GONE, PERSON, AUNT], year: 1987, precision: "decade" });
    expect(res).toEqual({ success: true, postId: "posts-1" });
    expect(h.db.tables.posts).toEqual([
      expect.objectContaining({ person_id: PERSON, author_id: ME, author_name: "Nadia", body: "At the beach", date_value: "1980-01-01", date_precision: "decade" }),
    ]);
    expect(h.db.tables.post_media).toEqual([
      expect.objectContaining({ post_id: "posts-1", position: 0, drive_original_id: "drvO", drive_display_id: "drvD", mime: "image/png", bytes_original: 2048 }),
    ]);
    expect(h.db.tables.media_uploads).toEqual([]);
    // The profile's own person and a deleted person are not tagged; duplicates once.
    expect(h.db.tables.post_tags).toEqual([{ post_id: "posts-1", person_id: AUNT }]);
    // media_uploads/post_media through the service door, as the member.
    expect(h.serviceActors.every((a) => a === ME)).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith("/person/[id]", "page");
  });

  test("only the member's own uploads count", async () => {
    h.db.tables.media_uploads[0].user_id = OTHER;
    expect(await createPost(withPhoto)).toEqual({ success: false, error: "A photo didn't finish uploading. Please try again." });
    expect(h.db.tables.posts).toEqual([]);
  });

  test("unreadable uploads read as unfinished", async () => {
    seed({ fail: (t, op) => (t === "media_uploads" && op === "select" ? new Error("connection lost") : null) });
    expect(await createPost(withPhoto)).toMatchObject({ success: false, error: expect.stringContaining("didn't finish") });
  });

  test("if the photos can't be attached, the post is taken down again as the member", async () => {
    seed({
      fail: (t, op) => (t === "post_media" && op === "insert" ? pgError("23514", "check violation") : null),
      call: () => [],
    });
    expect(await createPost(withPhoto)).toEqual({ success: false, error: "Couldn't attach the photos. Please try again." });
    expect(h.db.writes().find((w) => w.op === "call")).toEqual(expect.objectContaining({ table: "delete_post", args: ["posts-1"] }));
    // The uploads stay for another try.
    expect(h.db.tables.media_uploads).toHaveLength(2);
  });

  test("a refused post (RLS) is a plain failure with no photos attached", async () => {
    seed({ canWrite: (t) => t !== "posts" });
    expect(await createPost(withPhoto)).toEqual({ success: false, error: "Couldn't share that. Please try again." });
    expect(h.db.tables.post_media ?? []).toEqual([]);
  });

  test("a person not on the tree is refused before anything is written", async () => {
    expect(await createPost({ personId: GONE, body: "x" })).toEqual({ success: false, error: "That person isn't on the tree." });
    expect(h.db.writes()).toEqual([]);
  });

  test("signed out: refused without a query", async () => {
    h.userId = null;
    expect(await createPost({ personId: PERSON, body: "x" })).toMatchObject({ success: false });
    expect(getViewer).not.toHaveBeenCalled();
    expect(h.db.log).toEqual([]);
  });
});

describe("discardUploads", () => {
  test("bins and forgets only the member's own uploads", async () => {
    h.db.tables.media_uploads.push({ id: OTHER, user_id: OTHER, drive_file_id: "theirs" });
    await discardUploads([UP_O, OTHER]);
    expect(trashFile.mock.calls.map((c) => c[0])).toEqual(["drvO"]);
    expect(h.db.tables.media_uploads.map((u) => u.id).sort()).toEqual([OTHER, UP_D].sort());
  });

  test("ignores invalid ids and unapproved members", async () => {
    await discardUploads(["not-a-uuid"]);
    getViewer.mockResolvedValue({ approved: false, userId: ME, name: "Nadia" });
    await discardUploads([UP_O]);
    expect(h.db.writes()).toEqual([]);
  });
});

describe("updatePost / deletePost", () => {
  const post = { id: POST, person_id: PERSON, author_id: ME, title: "t", body: "b", date_precision: "year", deleted_at: null };
  const edit = { title: "New", body: "", year: 1999, precision: "around" as const, location: "" };

  test("the author edits words and date", async () => {
    seed({}, { posts: [{ ...post }] });
    expect(await updatePost(POST, edit)).toEqual({ success: true });
    expect(h.db.tables.posts[0]).toMatchObject({ title: "New", body: null, date_value: "1999-01-01", date_precision: "around", location: null });
  });

  test("someone else's post (RLS skips it) is refused", async () => {
    seed({ canWrite: (t) => t !== "posts" }, { posts: [{ ...post, author_id: OTHER }] });
    expect(await updatePost(POST, edit)).toEqual({ success: false, error: "Only the person who posted this can edit it." });
  });

  test("delete runs delete_post as the member and bins the photos after replying", async () => {
    seed({ call: () => [] });
    expect(await deletePost(POST)).toEqual({ success: true });
    expect(h.db.writes()).toEqual([expect.objectContaining({ op: "call", table: "delete_post", args: [POST] })]);
    expect(afterCallbacks).toHaveLength(1);
    await afterCallbacks[0]();
    expect(binDeletedPostPhotos).toHaveBeenCalled();
  });

  test("delete_post's permission refusal (42501) gets its own message", async () => {
    seed({ call: () => { throw pgError("42501", "Only the author, the profile owner or an admin can delete this."); } });
    expect(await deletePost(POST)).toEqual({ success: false, error: "Only the author, the profile owner or an admin can delete this." });
    seed({ call: () => { throw pgError("P0002", "Post not found."); } });
    expect(await deletePost(POST)).toEqual({ success: false, error: "Couldn't delete that." });
    expect(afterCallbacks).toHaveLength(0);
  });
});

describe("hearts, comments, tags", () => {
  test("a heart is added once and removed only for this member", async () => {
    expect(await setHeart(POST, true)).toEqual({ success: true });
    expect(await setHeart(POST, true)).toEqual({ success: true });
    h.db.tables.post_hearts.push({ post_id: POST, user_id: OTHER });
    expect(h.db.tables.post_hearts).toEqual([{ post_id: POST, user_id: ME }, { post_id: POST, user_id: OTHER }]);
    expect(await setHeart(POST, false)).toEqual({ success: true });
    expect(h.db.tables.post_hearts).toEqual([{ post_id: POST, user_id: OTHER }]);
  });

  test("a refused heart is reported", async () => {
    seed({ canWrite: () => false });
    expect(await setHeart(POST, true)).toEqual({ success: false, error: "Couldn't save that." });
  });

  test("comments are posted as the member, trimmed and capped", async () => {
    expect(await addComment(POST, "  Lovely  ")).toEqual({ success: true });
    expect(h.db.tables.post_comments).toEqual([expect.objectContaining({ post_id: POST, author_id: ME, author_name: "Nadia", body: "Lovely" })]);
    expect(await addComment(POST, "x".repeat(2001))).toMatchObject({ success: false });
    seed({ canWrite: () => false });
    expect(await addComment(POST, "hi")).toEqual({ success: false, error: "Couldn't post that comment." });
  });

  test("deleteComment calls delete_comment as the member; a refusal says so", async () => {
    seed({ call: () => [] });
    expect(await deleteComment(POST)).toEqual({ success: true });
    expect(h.db.writes()).toEqual([expect.objectContaining({ table: "delete_comment", args: [POST] })]);
    seed({ call: () => { throw pgError("42501", "no"); } });
    expect(await deleteComment(POST)).toEqual({ success: false, error: "You can't delete that comment." });
  });

  test("removeTag removes one tag; a tag RLS keeps them from removing counts as refused", async () => {
    seed({}, { post_tags: [{ post_id: POST, person_id: AUNT }, { post_id: POST, person_id: PERSON }] });
    expect(await removeTag(POST, AUNT)).toEqual({ success: true });
    expect(h.db.tables.post_tags).toEqual([{ post_id: POST, person_id: PERSON }]);
    seed({ canWrite: () => false }, { post_tags: [{ post_id: POST, person_id: AUNT }] });
    expect(await removeTag(POST, AUNT)).toEqual({ success: false, error: "You can't remove that tag." });
    expect(h.db.tables.post_tags).toHaveLength(1);
  });
});
