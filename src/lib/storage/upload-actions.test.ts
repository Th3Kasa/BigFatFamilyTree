import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  user: { id: "11111111-1111-4111-8111-111111111111", email: "a@b.test" } as { id: string; email: string } | null,
  authorizedUploadUrl: vi.fn(async () => "https://r2.test/put?sig" as string | null),
  canAccessObject: vi.fn(async () => true),
  headObject: vi.fn(async () => ({ contentLength: 100, contentType: "image/jpeg" }) as { contentLength: number; contentType: string | null } | null),
  getObject: vi.fn(async () => ({ bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), contentType: "image/jpeg" }) as { bytes: Uint8Array; contentType: string | null } | null),
  checkLimitStrict: vi.fn(async (_key: string, _id: string) => ({ success: true, unavailable: false, reset: 0, remaining: 59 })),
}));

vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => m.user }));
vi.mock("./access", () => ({ authorizedUploadUrl: m.authorizedUploadUrl, canAccessObject: m.canAccessObject }));
vi.mock("./r2", () => ({ headObject: m.headObject, getObject: m.getObject }));
vi.mock("@/lib/ratelimit", () => ({ checkLimitStrict: m.checkLimitStrict }));

import { finishPhotoUpload, startPhotoUpload } from "./upload-actions";

const PERSON = "5d0e7c1a-1111-4111-8111-111111111111";
const ROOT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp|gif)$/;

beforeEach(() => {
  vi.clearAllMocks();
  m.user = { id: "11111111-1111-4111-8111-111111111111", email: "a@b.test" };
});

describe("startPhotoUpload", () => {
  it("refuses types and sizes the photos bucket never accepted, before signing anything", async () => {
    for (const [contentType, size] of [
      ["text/html", 100],
      ["image/svg+xml", 100],
      ["", 100],
      ["image/jpeg", 0],
      ["image/jpeg", 1.5],
    ] as const) {
      const r = await startPhotoUpload({ contentType, size });
      expect(r, `${contentType} ${size}`).toEqual({ ok: false, error: "That file isn't a photo we can use (JPEG, PNG, WebP or GIF)." });
    }
    expect(await startPhotoUpload({ contentType: "image/png", size: 5 * 1024 * 1024 + 1 })).toEqual({
      ok: false,
      error: "That photo is too large (5 MB at most).",
    });
    expect(await startPhotoUpload({ personId: "../etc", contentType: "image/png", size: 10 })).toMatchObject({ ok: false });
    expect(await startPhotoUpload({ contentType: 5 as never, size: 10 })).toMatchObject({ ok: false });
    expect(await startPhotoUpload({ contentType: "image/jpeg", size: Number.NaN })).toMatchObject({ ok: false });
    expect(m.authorizedUploadUrl).not.toHaveBeenCalled();
  });

  it("needs a signed-in member", async () => {
    m.user = null;
    expect(await startPhotoUpload({ contentType: "image/jpeg", size: 10 })).toEqual({ ok: false, error: "Please sign in." });
    expect(m.authorizedUploadUrl).not.toHaveBeenCalled();
  });

  it("refuses a member the storage policy denies", async () => {
    m.authorizedUploadUrl.mockResolvedValueOnce(null);
    expect(await startPhotoUpload({ personId: PERSON, contentType: "image/jpeg", size: 10 })).toEqual({
      ok: false,
      error: "You can't change this photo.",
    });
  });

  it("names the file itself (root, or the person's folder) and signs the exact type and size", async () => {
    const root = await startPhotoUpload({ contentType: "image/webp", size: 1234 });
    expect(root.ok && ROOT_RE.test(root.path) && root.path.endsWith(".webp")).toBe(true);
    expect(m.authorizedUploadUrl).toHaveBeenLastCalledWith(m.user!.id, "photos", root.ok ? root.path : "", {
      contentType: "image/webp",
      contentLength: 1234,
    });

    const inFolder = await startPhotoUpload({ personId: PERSON.toUpperCase(), contentType: "image/png", size: 99 });
    expect(inFolder).toMatchObject({ ok: true, uploadUrl: "https://r2.test/put?sig" });
    const path = inFolder.ok ? inFolder.path : "";
    expect(path.startsWith(`${PERSON}/`)).toBe(true);
    expect(ROOT_RE.test(path.slice(PERSON.length + 1))).toBe(true);
  });

  it("is rate limited per member, before anything is signed, and fails closed", async () => {
    await startPhotoUpload({ contentType: "image/jpeg", size: 10 });
    expect(m.checkLimitStrict).toHaveBeenCalledWith("photoUpload", m.user!.id);

    m.checkLimitStrict.mockResolvedValueOnce({ success: false, unavailable: false, reset: 0, remaining: 0 });
    expect(await startPhotoUpload({ contentType: "image/jpeg", size: 10 })).toEqual({
      ok: false,
      error: "That's a lot of photo uploads for one hour. Please try again later.",
    });
    m.checkLimitStrict.mockResolvedValueOnce({ success: false, unavailable: true, reset: 0, remaining: 0 });
    expect(await startPhotoUpload({ contentType: "image/jpeg", size: 10 })).toEqual({
      ok: false,
      error: "Uploads are paused for a moment. Please try again shortly.",
    });
    expect(m.authorizedUploadUrl).toHaveBeenCalledTimes(1);
  });

  it("spends no token on input it refuses or a signed-out caller", async () => {
    await startPhotoUpload({ contentType: "text/html", size: 10 });
    m.user = null;
    await startPhotoUpload({ contentType: "image/jpeg", size: 10 });
    expect(m.checkLimitStrict).not.toHaveBeenCalled();
  });

  it("reports a storage failure without leaking it", async () => {
    m.authorizedUploadUrl.mockRejectedValueOnce(new Error("secret detail"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await startPhotoUpload({ contentType: "image/jpeg", size: 10 })).toEqual({ ok: false, error: "Upload failed. Please try again." });
    spy.mockRestore();
  });
});

describe("finishPhotoUpload", () => {
  it("accepts an object that landed with an allowed type, size and matching first bytes", async () => {
    expect(await finishPhotoUpload(`${PERSON}/a.jpg`)).toEqual({ ok: true });
    expect(m.canAccessObject).toHaveBeenCalledWith(m.user!.id, "photos", "write", `${PERSON}/a.jpg`);
    expect(m.getObject).toHaveBeenCalledWith("photos", `${PERSON}/a.jpg`, { bytes: 16 });
  });

  it("refuses unsafe names, signed-out callers and objects the member may not write", async () => {
    expect(await finishPhotoUpload("../a.jpg")).toMatchObject({ ok: false });
    m.user = null;
    expect(await finishPhotoUpload("a.jpg")).toEqual({ ok: false, error: "Please sign in." });
    m.user = { id: "11111111-1111-4111-8111-111111111111", email: "a@b.test" };
    m.canAccessObject.mockResolvedValueOnce(false);
    expect(await finishPhotoUpload("a.jpg")).toEqual({ ok: false, error: "You can't change this photo." });
    expect(m.headObject).not.toHaveBeenCalled();
  });

  it("doesn't trust what the browser claimed: checks what was stored", async () => {
    m.headObject.mockResolvedValueOnce(null);
    expect(await finishPhotoUpload("a.jpg")).toEqual({ ok: false, error: "Upload failed. Please try again." });
    m.headObject.mockResolvedValueOnce({ contentLength: 100, contentType: "text/html" });
    expect(await finishPhotoUpload("a.jpg")).toMatchObject({ ok: false });
    m.headObject.mockResolvedValueOnce({ contentLength: 6 * 1024 * 1024, contentType: "image/jpeg" });
    expect(await finishPhotoUpload("a.jpg")).toEqual({ ok: false, error: "That photo is too large (5 MB at most)." });
    // Labelled JPEG, but the bytes are HTML.
    m.getObject.mockResolvedValueOnce({ bytes: new TextEncoder().encode("<html><script>"), contentType: "image/jpeg" });
    expect(await finishPhotoUpload("a.jpg")).toEqual({ ok: false, error: "That file isn't a photo we can use (JPEG, PNG, WebP or GIF)." });
  });
});
