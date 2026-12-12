// @vitest-environment node
// createEvent / deleteEvent (src/lib/actions/events.ts) and the admin-only Drive
// actions (src/lib/actions/drive.ts), as the signed-in member.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { fakeDb, pgError, type FakeDb, type FakeOptions } from "@/tests/stubs/fake-tables";
import { OUT_OF_SCOPE } from "@/lib/people/write-errors";

const h = vi.hoisted(() => ({ userId: null as string | null, db: null as unknown as FakeDb }));

vi.mock("drizzle-orm", async (orig) => ({ ...(await orig()), ...(await import("@/tests/stubs/fake-tables")).predicates }));
vi.mock("@/lib/db/member", async () => {
  const { fakeMember } = await import("@/tests/stubs/fake-tables");
  return { memberDb: async () => fakeMember(h.userId, h.db.tx) };
});
const getViewer = vi.fn();
vi.mock("@/lib/timeline/viewer", () => ({ getViewer: (tx: unknown) => getViewer(tx) }));
const disconnect = vi.fn(async () => {});
vi.mock("@/lib/drive/client", () => ({ disconnect: () => disconnect() }));
const binDeletedPostPhotos = vi.fn(async (_n: number) => ({ available: true, remaining: 0 }));
vi.mock("@/lib/drive/bin", () => ({ binDeletedPostPhotos: (n: number) => binDeletedPostPhotos(n) }));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  },
}));

const { createEvent, deleteEvent } = await import("./events");
const { cleanUpDeletedPhotos, disconnectDrive } = await import("./drive");

const ME = "11111111-1111-4111-8111-111111111111";
const PERSON = "22222222-2222-4222-8222-222222222222";
const EVENT = "33333333-3333-4333-8333-333333333333";

function seed(opts: FakeOptions = {}) {
  h.db = fakeDb({ events: [{ id: EVENT, person_id: PERSON }] }, { defaults: (t, n) => ({ id: `${t}-${n}` }), ...opts });
}
const form = (o: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, v);
  return fd;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.userId = ME;
  seed();
});

describe("createEvent", () => {
  test("invalid fields come back per field, nothing written", async () => {
    const res = await createEvent(PERSON, null, form({ type: "custom" }));
    expect(res).toMatchObject({ success: false, fieldErrors: { custom_label: expect.any(String) } });
    expect(h.db.log).toEqual([]);
  });

  test("signed out: refused before any write", async () => {
    h.userId = null;
    expect(await createEvent(PERSON, null, form({ type: "birth" }))).toEqual({ success: false, error: "Not signed in." });
    expect(h.db.log).toEqual([]);
  });

  test("adds the memory as a family contribution by the member", async () => {
    const res = await createEvent(PERSON, null, form({ type: "birth", date_value: "1950", date_precision: "year", location: "Cairo" }));
    expect(res).toEqual({ success: true, id: "events-1" });
    expect(h.db.tables.events[1]).toEqual(
      expect.objectContaining({
        person_id: PERSON,
        type: "birth",
        date_value: "1950",
        date_precision: "year",
        location: "Cairo",
        custom_label: null,
        source_type: "family_contribution",
        contributed_by: ME,
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith(`/person/${PERSON}`);
  });

  test("an insert RLS refuses reads as the close-family message", async () => {
    seed({ canWrite: () => false });
    expect(await createEvent(PERSON, null, form({ type: "birth" }))).toEqual({ success: false, error: OUT_OF_SCOPE });
  });
});

describe("deleteEvent", () => {
  test("deletes the member's own-family event", async () => {
    expect(await deleteEvent(EVENT, PERSON)).toEqual({ success: true });
    expect(h.db.tables.events).toEqual([]);
    expect(revalidatePath).toHaveBeenCalledWith(`/person/${PERSON}`);
  });

  test("nothing deleted (RLS skipped it, or no such event) is a refusal", async () => {
    seed({ canWrite: () => false });
    expect(await deleteEvent(EVENT, PERSON)).toEqual({ success: false, error: OUT_OF_SCOPE });
    expect(h.db.tables.events).toHaveLength(1);
  });

  test("a database error comes back as its message", async () => {
    seed({ fail: (t, op) => (op === "delete" ? pgError("22P02", 'invalid input syntax for type uuid: "x"') : null) });
    expect(await deleteEvent("x", PERSON)).toEqual({ success: false, error: 'invalid input syntax for type uuid: "x"' });
  });
});

describe("Drive actions: admins only", () => {
  test("signed out: refused without reading anything", async () => {
    h.userId = null;
    await expect(disconnectDrive()).rejects.toThrow("Only admins can disconnect Google Drive.");
    await expect(cleanUpDeletedPhotos()).rejects.toThrow("Only admins can clean up photos.");
    expect(getViewer).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    expect(binDeletedPostPhotos).not.toHaveBeenCalled();
  });

  test("a member who isn't an admin is refused", async () => {
    getViewer.mockResolvedValue({ userId: ME, isAdmin: false, approved: true });
    await expect(disconnectDrive()).rejects.toThrow("Only admins");
    await expect(cleanUpDeletedPhotos()).rejects.toThrow("Only admins");
    expect(disconnect).not.toHaveBeenCalled();
  });

  test("a viewer that can't be read counts as not an admin (fails closed)", async () => {
    getViewer.mockRejectedValue(new Error("connection lost"));
    await expect(disconnectDrive()).rejects.toThrow("Only admins");
    expect(disconnect).not.toHaveBeenCalled();
  });

  test("an admin disconnects; the viewer is read in the member's own transaction", async () => {
    getViewer.mockResolvedValue({ userId: ME, isAdmin: true, approved: true });
    await disconnectDrive();
    expect(getViewer).toHaveBeenCalledWith(h.db.tx);
    expect(disconnect).toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/admin");
  });

  test.each([
    [{ available: true, remaining: 0 }, "cleaned"],
    [{ available: true, remaining: 3 }, "cleaned-partly"],
    [{ available: false, remaining: 0 }, "cleanup-unavailable"],
  ])("cleanup %o -> /admin?drive=%s", async (result, flag) => {
    getViewer.mockResolvedValue({ userId: ME, isAdmin: true, approved: true });
    binDeletedPostPhotos.mockResolvedValue(result);
    await expect(cleanUpDeletedPhotos()).rejects.toMatchObject({ to: `/admin?drive=${flag}` });
    expect(binDeletedPostPhotos).toHaveBeenCalledWith(200);
  });
});
