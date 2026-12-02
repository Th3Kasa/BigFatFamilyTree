import { afterEach, describe, expect, it, vi } from "vitest";
import { S3Client, S3ServiceException } from "@aws-sdk/client-s3";

vi.mock("@/lib/env", () => ({
  env: () => ({
    R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    R2_ACCESS_KEY_ID: "test-access-key",
    R2_SECRET_ACCESS_KEY: "test-secret-key",
    R2_BUCKET: "bfft-media-test",
  }),
}));

import { deleteObjects, headObject, objectKey, presignGet, presignPut, StorageInputError, urlTtl } from "./r2";

afterEach(() => vi.restoreAllMocks());

const query = (url: string) => new URL(url).searchParams;

describe("objectKey", () => {
  it("prefixes the old Supabase bucket and keeps the object name exactly", () => {
    expect(objectKey("photos", "9f1c2d3e-0000-4000-8000-000000000000.jpg")).toBe("photos/9f1c2d3e-0000-4000-8000-000000000000.jpg");
    expect(objectKey("photos", "5d0e7c1a-1111-4111-8111-111111111111/ab_c-1.png")).toBe(
      "photos/5d0e7c1a-1111-4111-8111-111111111111/ab_c-1.png",
    );
    expect(objectKey("audio", "clip.mp3")).toBe("audio/clip.mp3");
  });

  it("refuses names that could escape the bucket prefix, and unknown buckets", () => {
    for (const bad of ["", "../x.jpg", "a/../b.jpg", "/x.jpg", "a//b.jpg", "a/", ".hidden", "https://x.test/a.jpg", "a b.jpg", "a\\b.jpg"]) {
      expect(() => objectKey("photos", bad), bad).toThrow(StorageInputError);
    }
    expect(() => objectKey("backups" as never, "x.jpg")).toThrow(StorageInputError);
  });
});

describe("urlTtl", () => {
  it("never exceeds 5 minutes and rejects nonsense", () => {
    expect(urlTtl()).toBe(300);
    expect(urlTtl(60)).toBe(60);
    expect(urlTtl(3600)).toBe(300);
    expect(urlTtl(90.9)).toBe(90);
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => urlTtl(bad)).toThrow(StorageInputError);
  });
});

describe("presignGet", () => {
  it("signs a GET for the mapped key that expires within 5 minutes", async () => {
    const url = await presignGet("photos", "abc/x.jpg", 3600);
    const u = new URL(url);
    expect(u.hostname).toContain("0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com");
    expect(url).toContain("bfft-media-test");
    expect(u.pathname.endsWith("/photos/abc/x.jpg")).toBe(true);
    expect(query(url).get("X-Amz-Expires")).toBe("300");
    expect(url).not.toContain("test-secret-key");
    expect(url).not.toMatch(/x-amz-checksum/i);
  });

  it("refuses an unsafe name before signing anything", async () => {
    await expect(presignGet("photos", "../etc/passwd")).rejects.toThrow(StorageInputError);
  });
});

describe("presignPut", () => {
  it("signs content-type and content-length into the URL, with a TTL of at most 5 minutes", async () => {
    const url = await presignPut("photos", "abc/x.jpg", { contentType: "image/jpeg", contentLength: 1234 }, 900);
    const q = query(url);
    const signed = (q.get("X-Amz-SignedHeaders") ?? "").split(";");
    expect(signed).toEqual(expect.arrayContaining(["content-length", "content-type", "host"]));
    expect(q.get("X-Amz-Expires")).toBe("300");
    expect(url).not.toMatch(/x-amz-checksum|x-amz-sdk-checksum/i);
  });

  it("binds the exact size and type: a different size or type gives a different signature", async () => {
    const a = query(await presignPut("photos", "x.jpg", { contentType: "image/jpeg", contentLength: 100 }));
    const b = query(await presignPut("photos", "x.jpg", { contentType: "image/jpeg", contentLength: 101 }));
    const c = query(await presignPut("photos", "x.jpg", { contentType: "image/png", contentLength: 100 }));
    // Same second, so only the signed headers can differ.
    if (a.get("X-Amz-Date") === b.get("X-Amz-Date")) expect(a.get("X-Amz-Signature")).not.toBe(b.get("X-Amz-Signature"));
    if (a.get("X-Amz-Date") === c.get("X-Amz-Date")) expect(a.get("X-Amz-Signature")).not.toBe(c.get("X-Amz-Signature"));
  });

  it("enforces the old bucket's types and size limits (photos: images, 5 MB)", async () => {
    const put = (contentType: string, contentLength: number, maxBytes?: number) =>
      presignPut("photos", "x.jpg", { contentType, contentLength, maxBytes });
    await expect(put("text/html", 100)).rejects.toThrow(StorageInputError);
    await expect(put("image/svg+xml", 100)).rejects.toThrow(StorageInputError);
    await expect(put("image/jpeg", 0)).rejects.toThrow(StorageInputError);
    await expect(put("image/jpeg", 1.5)).rejects.toThrow(StorageInputError);
    await expect(put("image/jpeg", 5 * 1024 * 1024 + 1)).rejects.toThrow(StorageInputError);
    await expect(put("image/jpeg", 5 * 1024 * 1024)).resolves.toMatch(/^https:/);
    await expect(put("image/jpeg", 2000, 1000)).rejects.toThrow(StorageInputError);
    // A caller's cap can only tighten the bucket's limit, never raise it.
    await expect(put("image/jpeg", 6 * 1024 * 1024, 100 * 1024 * 1024)).rejects.toThrow(StorageInputError);
    await expect(presignPut("audio", "a.mp3", { contentType: "image/jpeg", contentLength: 10 })).rejects.toThrow(StorageInputError);
    await expect(presignPut("audio", "a.mp3", { contentType: "audio/mpeg", contentLength: 10 })).resolves.toMatch(/^https:/);
  });
});

describe("headObject / deleteObjects", () => {
  it("returns null for a missing object and the size and type otherwise", async () => {
    const send = vi.spyOn(S3Client.prototype, "send");
    send.mockRejectedValueOnce(new S3ServiceException({ name: "NotFound", $fault: "client", $metadata: { httpStatusCode: 404 } }));
    expect(await headObject("photos", "x.jpg")).toBeNull();
    send.mockResolvedValueOnce({ ContentLength: 42, ContentType: "image/png" } as never);
    expect(await headObject("photos", "x.jpg")).toEqual({ contentLength: 42, contentType: "image/png" });
    send.mockRejectedValueOnce(new Error("boom"));
    await expect(headObject("photos", "x.jpg")).rejects.toThrow("boom");
  });

  it("deletes the mapped keys and reports the ones R2 refused", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValueOnce({ Errors: [{ Key: "photos/b.jpg", Code: "InternalError" }] } as never);
    expect(await deleteObjects("photos", ["a.jpg", "b.jpg", "a.jpg"])).toEqual(["b.jpg"]);
    const input = (send.mock.calls[0][0] as { input: { Delete: { Objects: { Key: string }[] } } }).input;
    expect(input.Delete.Objects).toEqual([{ Key: "photos/a.jpg" }, { Key: "photos/b.jpg" }]);
    await expect(deleteObjects("photos", ["../x"])).rejects.toThrow(StorageInputError);
  });
});
