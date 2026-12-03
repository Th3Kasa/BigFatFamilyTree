import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  user: { id: "11111111-1111-4111-8111-111111111111", email: "a@b.test" } as { id: string; email: string } | null,
  canAccessObject: vi.fn(async () => true),
  getObject: vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" }) as { bytes: Uint8Array; contentType: string | null } | null),
  resize: vi.fn(async (body: Uint8Array, type: string) => ({ body, type })),
}));

vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => m.user }));
vi.mock("@/lib/storage/access", () => ({ canAccessObject: m.canAccessObject }));
vi.mock("@/lib/storage/r2", () => ({ getObject: m.getObject }));
vi.mock("@/lib/media/resize", () => ({ resizeForDisplay: m.resize }));

import { GET } from "./route";

const req = (qs: string, headers: Record<string, string> = {}) => new NextRequest(`https://site.test/api/photo?${qs}`, { headers });

beforeEach(() => {
  vi.clearAllMocks();
  m.user = { id: "11111111-1111-4111-8111-111111111111", email: "a@b.test" };
});

describe("GET /api/photo", () => {
  it("serves an allowed photo, checked as the member before it is read", async () => {
    const res = await GET(req("p=abc%2Fx.png&w=128"));
    expect(res.status).toBe(200);
    expect(m.canAccessObject).toHaveBeenCalledWith(m.user!.id, "photos", "read", "abc/x.png");
    expect(m.getObject).toHaveBeenCalledWith("photos", "abc/x.png");
    expect(m.resize).toHaveBeenCalledWith(expect.any(Uint8Array), "image/png", 128);
    expect(res.headers.get("cache-control")).toBe("private, max-age=604800, immutable");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });

  it("404s for signed-out visitors and members the policy denies, without reading the file", async () => {
    m.user = null;
    expect((await GET(req("p=x.jpg&w=384"))).status).toBe(404);
    m.user = { id: "11111111-1111-4111-8111-111111111111", email: "a@b.test" };
    m.canAccessObject.mockResolvedValueOnce(false);
    expect((await GET(req("p=x.jpg&w=384"))).status).toBe(404);
    expect(m.getObject).not.toHaveBeenCalled();
  });

  it("404s for bad paths, sizes, external URLs, missing files and storage errors", async () => {
    for (const qs of ["p=..%2Fx.jpg&w=384", "p=x.jpg&w=500", "p=https%3A%2F%2Fevil.test%2Fa.jpg&w=384", "w=384"]) {
      expect((await GET(req(qs))).status, qs).toBe(404);
    }
    expect(m.canAccessObject).not.toHaveBeenCalled();
    m.getObject.mockResolvedValueOnce(null);
    expect((await GET(req("p=x.jpg"))).status).toBe(404);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    m.getObject.mockRejectedValueOnce(new Error("r2 down"));
    expect((await GET(req("p=x.jpg"))).status).toBe(404);
    spy.mockRestore();
  });

  it("serves the stored type only for the four photo types (sharp missing or failed)", async () => {
    for (const [stored, served] of [
      ["image/png", "image/png"],
      ["image/jpeg", "image/jpeg"],
      ["image/webp", "image/webp"],
      ["image/gif", "image/gif"],
      ["IMAGE/PNG; charset=binary", "image/png"],
    ] as const) {
      m.getObject.mockResolvedValueOnce({ bytes: new Uint8Array([1, 2, 3]), contentType: stored });
      const res = await GET(req("p=x.png&w=384"));
      expect(res.status, stored).toBe(200);
      expect(res.headers.get("content-type"), stored).toBe(served);
      expect(res.headers.get("content-disposition"), stored).toBeNull();
    }
  });

  it("anything else is opaque bytes, as an attachment, still nosniff + sandboxed", async () => {
    for (const stored of ["text/html", "image/svg+xml", "application/xhtml+xml", "application/javascript", "image/heic"]) {
      m.getObject.mockResolvedValueOnce({ bytes: new Uint8Array([60, 104, 116]), contentType: stored });
      const res = await GET(req("p=x.png&w=384"));
      expect(res.status, stored).toBe(200);
      expect(res.headers.get("content-type"), stored).toBe("application/octet-stream");
      expect(res.headers.get("content-disposition"), stored).toBe("attachment");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    }
  });

  it("answers 304 from the browser's own copy", async () => {
    const res = await GET(req("p=x.jpg&w=384", { "if-none-match": '"x.jpg-384"' }));
    expect(res.status).toBe(304);
  });
});
