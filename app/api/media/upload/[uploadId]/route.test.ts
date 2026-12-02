import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const ME = "11111111-1111-4111-8111-111111111111";
const UPLOAD = "22222222-2222-4222-8222-222222222222";

const m = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  approved: true,
  row: null as Record<string, unknown> | null,
  updates: [] as Record<string, unknown>[],
  serviceActors: [] as (string | null)[],
  sendChunk: vi.fn(async () => ({ done: true, fileId: "drive-file" }) as { done: true; fileId: string } | { done: false; received: number }),
}));

vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => m.user }));
vi.mock("@/lib/db/client", () => ({
  withUser: async (_id: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async () => ({ rows: [{ ok: m.approved }] }) }),
}));
vi.mock("@/lib/db/service", () => ({
  withService: async (actor: string | null, fn: (tx: unknown) => Promise<unknown>) => {
    m.serviceActors.push(actor);
    const tx = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => (m.row ? [m.row] : []) }) }) }),
      update: () => ({
        set: (v: Record<string, unknown>) => ({
          where: async () => {
            m.updates.push(v);
          },
        }),
      }),
    };
    return fn(tx);
  },
}));
vi.mock("@/lib/drive/client", () => ({
  DriveError: class DriveError extends Error {
    status = 502;
  },
  sendChunk: m.sendChunk,
}));

import { PUT } from "./route";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const put = (body: Uint8Array, start = 0) =>
  PUT(
    new NextRequest(`https://site.test/api/media/upload/${UPLOAD}`, {
      method: "PUT",
      headers: { "x-chunk-start": String(start) },
      body: body as unknown as BodyInit,
    }),
    { params: Promise.resolve({ uploadId: UPLOAD }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.user = { id: ME, email: "a@b.test" };
  m.approved = true;
  m.updates = [];
  m.serviceActors = [];
  m.row = {
    id: UPLOAD,
    user_id: ME,
    mime: "image/jpeg",
    expected_bytes: JPEG.byteLength,
    received_bytes: 0,
    session_url: "https://drive.test/session",
    drive_file_id: null,
    created_at: new Date().toISOString(),
  };
});

describe("PUT /api/media/upload/[uploadId]", () => {
  it("needs a signed-in, approved member", async () => {
    m.user = null;
    expect((await put(JPEG)).status).toBe(401);
    m.user = { id: ME, email: "a@b.test" };
    m.approved = false;
    expect((await put(JPEG)).status).toBe(401);
    expect(m.sendChunk).not.toHaveBeenCalled();
  });

  it("only the uploader can send chunks to their upload", async () => {
    m.row = { ...m.row, user_id: "33333333-3333-4333-8333-333333333333" };
    expect((await put(JPEG)).status).toBe(404);
    m.row = null;
    expect((await put(JPEG)).status).toBe(404);
    expect(m.sendChunk).not.toHaveBeenCalled();
  });

  it("refuses a first chunk that isn't the declared image type", async () => {
    expect((await put(new TextEncoder().encode("<html>ab"))).status).toBe(415);
  });

  it("forwards the chunk to Drive and records the finished file, acting as the uploader", async () => {
    const res = await put(JPEG);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ done: true });
    expect(m.updates).toEqual([{ received_bytes: JPEG.byteLength, drive_file_id: "drive-file" }]);
    expect(m.serviceActors.every((a) => a === ME)).toBe(true);
  });
});
