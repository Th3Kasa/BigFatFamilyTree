// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeDb, type FakeDb, type Row } from "@/tests/stubs/fake-tables";

const { getViewer, checkLimitStrict, refundLimit, startUpload, trashFile, afterCallbacks, h } = vi.hoisted(() => ({
  getViewer: vi.fn(),
  checkLimitStrict: vi.fn(),
  refundLimit: vi.fn(),
  startUpload: vi.fn(),
  trashFile: vi.fn(),
  afterCallbacks: [] as (() => unknown)[],
  // The database the actions see: member statements (RLS) and service ones (media_uploads) share it.
  h: { userId: null as string | null, db: null as unknown as FakeDb, serviceActors: [] as (string | null)[] },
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
vi.mock("@/lib/timeline/viewer", () => ({ getViewer }));
vi.mock("@/lib/ratelimit", () => ({ checkLimitStrict, refundLimit, checkLimit: vi.fn(async () => ({ success: true })) }));
vi.mock("@/lib/drive/client", () => ({
  DriveError: class DriveError extends Error {},
  ensureFolder: vi.fn(async () => "folder"),
  safeFileName: (s: string) => s,
  startUpload,
  trashFile,
}));
vi.mock("@/lib/drive/bin", () => ({ binDeletedPostPhotos: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => afterCallbacks.push(fn) }));

import { createPost, startPhotoUploads } from "@/lib/actions/timeline";
import { GIVE_UP_UPLOAD_MS, POSTABLE_UPLOAD_MS } from "@/lib/media/limits";

const ME = "11111111-1111-4111-8111-111111111111";
const PERSON = "22222222-2222-4222-8222-222222222222";
const UP_O = "33333333-3333-4333-8333-333333333333";
const UP_D = "44444444-4444-4444-8444-444444444444";
const MB = 1024 * 1024;
const photo = { originalBytes: 10 * MB, originalMime: "image/jpeg", displayBytes: MB };
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** The tree has Nadia on it; media_uploads holds `uploads` (other members' stale ones included). */
function useDb({ uploads = [] as Row[] } = {}) {
  h.db = fakeDb({
    people: [{ id: PERSON, given_en: "Nadia", family_name_en: "Haddad", given_ar: null, family_name_ar: null, deleted_at: null }],
    media_uploads: uploads,
  });
}
const uploadIds = () => (h.db.tables.media_uploads ?? []).map((u) => u.id);

const ok = { success: true, unavailable: false, remaining: 10, reset: 0 };
const refused = { success: false, unavailable: false, remaining: 0, reset: 0 };
const down = { success: false, unavailable: true, remaining: 0, reset: 0 };
/** Set what each limiter answers. */
function limits(answers: Partial<Record<"upload" | "uploadBudget" | "uploadBudgetFamily", object>>) {
  checkLimitStrict.mockImplementation(async (key: string) => answers[key as keyof typeof answers] ?? ok);
}

beforeEach(() => {
  vi.clearAllMocks();
  afterCallbacks.length = 0;
  h.userId = ME;
  h.serviceActors = [];
  getViewer.mockResolvedValue({ approved: true, userId: ME, name: "Nadia" });
  limits({});
  startUpload.mockResolvedValue("https://www.googleapis.com/upload/drive/v3/files?upload_id=x");
  trashFile.mockResolvedValue(true);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("startPhotoUploads: protecting the owner's Drive", () => {
  it("refuses (fails closed) when the rate limiter can't be reached", async () => {
    useDb();
    limits({ upload: down });
    expect(await startPhotoUploads(PERSON, [photo])).toMatchObject({ success: false });
    expect(startUpload).not.toHaveBeenCalled();
  });

  it("takes the photos' size, in whole megabytes, from the member's and the family's daily budgets", async () => {
    useDb();
    expect(await startPhotoUploads(PERSON, [photo, photo])).toMatchObject({ success: true });
    expect(checkLimitStrict).toHaveBeenCalledWith("uploadBudget", ME, 22);
    expect(checkLimitStrict).toHaveBeenCalledWith("uploadBudgetFamily", "family", 22);
    expect(startUpload).toHaveBeenCalledTimes(4);
    expect(refundLimit).not.toHaveBeenCalled();
  });

  it("records each upload as the member's own, through the service door with the member as actor", async () => {
    useDb();
    const res = await startPhotoUploads(PERSON, [photo]);
    expect(res).toMatchObject({ success: true });
    const rows = h.db.tables.media_uploads;
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.user_id === ME)).toBe(true);
    expect(rows.map((r) => r.variant).sort()).toEqual(["display", "original"]);
    expect(h.serviceActors).toEqual([ME, ME]);
    if (res.success) expect(res.uploads).toEqual([{ original: rows.find((r) => r.variant === "original")!.id, display: rows.find((r) => r.variant === "display")!.id }]);
  });

  it("a database failure recording an upload gives our own message and both budgets back", async () => {
    useDb();
    h.db = fakeDb(h.db.tables, { fail: (t, op) => (t === "media_uploads" && op === "insert" ? new Error("Failed query: insert … params: secret") : null) });
    const res = await startPhotoUploads(PERSON, [photo]);
    expect(res).toEqual({ success: false, error: "Couldn't start the upload. Please try again." });
    expect(refundLimit).toHaveBeenCalledWith("uploadBudget", ME, 11);
    expect(refundLimit).toHaveBeenCalledWith("uploadBudgetFamily", "family", 11);
  });

  it("every upload costs at least one unit, however small", async () => {
    useDb();
    await startPhotoUploads(PERSON, [{ originalBytes: 10, originalMime: "image/jpeg", displayBytes: 10 }]);
    expect(checkLimitStrict).toHaveBeenCalledWith("uploadBudget", ME, 1);
  });

  it("refuses once the member's day is used up", async () => {
    useDb();
    limits({ uploadBudget: refused });
    expect(await startPhotoUploads(PERSON, [photo])).toMatchObject({ success: false, error: expect.stringContaining("today") });
    expect(startUpload).not.toHaveBeenCalled();
  });

  it("refuses once the family's day is used up, and gives the member's share back", async () => {
    useDb();
    limits({ uploadBudgetFamily: refused });
    expect(await startPhotoUploads(PERSON, [photo])).toMatchObject({ success: false, error: expect.stringContaining("family") });
    expect(refundLimit).toHaveBeenCalledWith("uploadBudget", ME, 11);
    expect(startUpload).not.toHaveBeenCalled();
  });

  it("refuses when the budgets can't be read", async () => {
    useDb();
    limits({ uploadBudget: down });
    expect(await startPhotoUploads(PERSON, [photo])).toMatchObject({ success: false, error: expect.stringContaining("paused") });
  });

  it("gives both budgets back if Drive couldn't start the uploads", async () => {
    useDb();
    startUpload.mockRejectedValue(new Error("Drive is down"));
    expect(await startPhotoUploads(PERSON, [photo])).toMatchObject({ success: false });
    expect(refundLimit).toHaveBeenCalledWith("uploadBudget", ME, 11);
    expect(refundLimit).toHaveBeenCalledWith("uploadBudgetFamily", "family", 11);
  });

  it("refuses a person who isn't on the tree (deleted, or not visible to the member)", async () => {
    useDb();
    h.db.tables.people[0].deleted_at = ago(1000);
    expect(await startPhotoUploads(PERSON, [photo])).toEqual({ success: false, error: "That person isn't on the tree." });
    expect(startUpload).not.toHaveBeenCalled();
  });

  it("refuses a signed-out or unapproved member before touching anything", async () => {
    useDb();
    getViewer.mockResolvedValue({ approved: false, userId: ME, name: "Nadia" });
    expect(await startPhotoUploads(PERSON, [photo])).toMatchObject({ success: false, error: expect.stringContaining("approved") });
    h.userId = null;
    expect(await startPhotoUploads(PERSON, [photo])).toMatchObject({ success: false, error: expect.stringContaining("approved") });
    expect(checkLimitStrict).not.toHaveBeenCalled();
  });
});

describe("abandoned uploads", () => {
  it("are binned oldest first in the background and forgotten", async () => {
    useDb({
      uploads: [
        { id: "b", user_id: "someone", drive_file_id: null, created_at: ago(30 * 60 * 60 * 1000) },
        { id: "a", user_id: "someone", drive_file_id: "driveFileAAAAAA", created_at: ago(40 * 60 * 60 * 1000) },
        { id: "c", user_id: "someone", drive_file_id: "driveFileCCCCCC", created_at: ago(31 * 60 * 60 * 1000) },
        { id: "fresh", user_id: "someone", drive_file_id: "driveFileFFFFFF", created_at: ago(60 * 1000) },
      ],
    });
    await startPhotoUploads(PERSON, [photo]);
    expect(afterCallbacks).toHaveLength(1);
    h.serviceActors = [];
    await afterCallbacks[0]();
    // Oldest first; a fresh upload is left alone.
    expect(trashFile.mock.calls.map((c) => c[0])).toEqual(["driveFileAAAAAA", "driveFileCCCCCC"]);
    expect(uploadIds()).toContain("fresh");
    expect(uploadIds().filter((id) => ["a", "b", "c"].includes(id as string))).toEqual([]);
    // Housekeeping is not done for the member: no actor.
    expect(h.serviceActors.every((a) => a === null)).toBe(true);
  });

  it("are kept for another try if Drive won't bin them, and given up on after a week", async () => {
    useDb({
      uploads: [
        { id: "recent", user_id: "someone", drive_file_id: "driveFileAAAAAA", created_at: ago(30 * 60 * 60 * 1000) },
        { id: "ancient", user_id: "someone", drive_file_id: "driveFileBBBBBB", created_at: ago(GIVE_UP_UPLOAD_MS + 1000) },
      ],
    });
    trashFile.mockResolvedValue(false);
    await startPhotoUploads(PERSON, [photo]);
    await afterCallbacks[0]();
    expect(uploadIds()).toContain("recent");
    expect(uploadIds()).not.toContain("ancient");
  });

  it("a database error in the sweep is swallowed (it runs after the reply)", async () => {
    useDb({ uploads: [{ id: "a", user_id: "someone", drive_file_id: "driveFileAAAAAA", created_at: ago(30 * 60 * 60 * 1000) }] });
    await startPhotoUploads(PERSON, [photo]);
    h.db = fakeDb(h.db.tables, { fail: (t, op) => (t === "media_uploads" && op === "select" ? new Error("connection lost") : null) });
    await expect(afterCallbacks[0]()).resolves.toBeUndefined();
    expect(trashFile).not.toHaveBeenCalled();
  });

  it("can't be posted once they're close to being binned", async () => {
    const row = (id: string, variant: string) => ({
      id,
      user_id: ME,
      variant,
      mime: "image/jpeg",
      expected_bytes: MB,
      drive_file_id: "driveFile" + id.slice(0, 6),
      created_at: ago(POSTABLE_UPLOAD_MS + 60 * 1000),
    });
    useDb({ uploads: [row(UP_O, "original"), row(UP_D, "display")] });
    const res = await createPost({ personId: PERSON, photos: [{ original: UP_O, display: UP_D, width: 10, height: 10 }] });
    expect(res).toMatchObject({ success: false, error: expect.stringContaining("too long ago") });
    expect(h.db.tables.posts ?? []).toEqual([]);
  });
});
