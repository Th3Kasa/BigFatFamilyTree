// Mocks the service-role database, so (like the code it tests) it is marked server-only.
import "server-only";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

vi.mock("server-only", () => ({}));

type Row = { id: string; drive_original_id: string; drive_display_id: string };
const state = {
  rows: [] as Row[],
  count: 0,
  selectError: null as null | Error,
  updated: [] as string[],
  actors: [] as Array<string | null>,
  sql: [] as string[],
};

const dialect = new PgDialect();

// The service-role transaction: the select returns the rows (each with the
// window count, as Postgres would), the update records which post_media row
// was stamped as binned.
vi.mock("@/lib/db/service", () => ({
  withService: async (actor: string | null, fn: (tx: unknown) => Promise<unknown>) => {
    state.actors.push(actor);
    return fn({
      execute: async (q: SQL) => {
        const { sql, params } = dialect.sqlToQuery(q);
        state.sql.push(sql.replace(/\s+/g, " ").trim());
        if (/^select/.test(sql.trim())) {
          if (state.selectError) throw state.selectError;
          const limit = Number(params[0]);
          return { rows: state.rows.slice(0, limit).map((r) => ({ ...r, total: state.count })) };
        }
        state.updated.push(String(params[0]));
        return { rows: [] };
      },
    });
  },
}));

const trashFile = vi.fn(async (id: string) => !id.startsWith("offline"));
vi.mock("./client", () => ({ trashFile: (id: string) => trashFile(id) }));

const { binDeletedPostPhotos, countDeletedPostPhotos } = await import("./bin");

beforeEach(() => {
  state.rows = [];
  state.count = 0;
  state.selectError = null;
  state.updated = [];
  state.actors = [];
  state.sql = [];
  trashFile.mockClear();
});

describe("binning photos of deleted posts", () => {
  it("bins the original and the timeline copy, then records it (service role, no member involved)", async () => {
    state.rows = [{ id: "m1", drive_original_id: "orig-aaaaaaaaaa", drive_display_id: "disp-aaaaaaaaaa" }];
    state.count = 1;
    expect(await binDeletedPostPhotos()).toEqual({ binned: 1, remaining: 0, available: true });
    expect(trashFile.mock.calls.map((c) => c[0]).sort()).toEqual(["disp-aaaaaaaaaa", "orig-aaaaaaaaaa"]);
    expect(state.updated).toEqual(["m1"]);
    expect(state.actors).toEqual([null, null]);
    expect(state.sql[0]).toContain("where p.deleted_at is not null and pm.drive_trashed_at is null");
    expect(state.sql[1]).toBe("update public.post_media set drive_trashed_at = now() where id = $1::uuid");
  });

  it("leaves a photo for next time when Drive couldn't take one of its files", async () => {
    state.rows = [
      { id: "ok", drive_original_id: "orig-bbbbbbbbbb", drive_display_id: "disp-bbbbbbbbbb" },
      { id: "retry", drive_original_id: "offline-cccccccc", drive_display_id: "disp-cccccccccc" },
    ];
    state.count = 2;
    expect(await binDeletedPostPhotos()).toEqual({ binned: 1, remaining: 1, available: true });
    expect(state.updated).toEqual(["ok"]);
  });

  it("does nothing, and says so, before the database change is applied", async () => {
    state.selectError = Object.assign(new Error("Failed query"), {
      cause: { code: "42703", message: "column pm.drive_trashed_at does not exist" },
    });
    expect(await binDeletedPostPhotos()).toEqual({ binned: 0, remaining: 0, available: false });
    expect(await countDeletedPostPhotos()).toBeNull();
    expect(trashFile).not.toHaveBeenCalled();
  });

  it("counts what's still waiting", async () => {
    state.rows = [{ id: "m1", drive_original_id: "orig-aaaaaaaaaa", drive_display_id: "disp-aaaaaaaaaa" }];
    state.count = 7;
    expect(await countDeletedPostPhotos()).toBe(7);
    state.rows = [];
    state.count = 0;
    expect(await countDeletedPostPhotos()).toBe(0);
  });
});
