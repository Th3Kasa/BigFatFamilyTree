import { beforeEach, describe, expect, it, vi } from "vitest";

// The DB check is mocked: each test sets the row the member's query returns.
const db = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  calls: [] as { userId: string; params: unknown[] }[],
}));

vi.mock("@/lib/db/client", () => ({
  withUser: async (userId: string, fn: (tx: unknown) => Promise<unknown>) => {
    if (!/^[0-9a-f-]{36}$/i.test(userId)) throw new Error("withUser: invalid uuid");
    const tx = {
      execute: async (q: { queryChunks?: unknown[] }) => {
        const params = (q.queryChunks ?? []).filter((c) => c === null || typeof c === "string");
        db.calls.push({ userId, params });
        return { rows: db.row ? [db.row] : [] };
      },
    };
    return fn(tx);
  },
}));

const r2 = vi.hoisted(() => ({
  presignGet: vi.fn(async () => "https://r2.test/get"),
  presignPut: vi.fn(async () => "https://r2.test/put"),
  deleteObjects: vi.fn(async () => [] as string[]),
}));
vi.mock("./r2", () => r2);

import {
  authorizedDelete,
  authorizedReadUrl,
  authorizedUploadUrl,
  canAccessObject,
  folderOf,
  folderPersonId,
  policyAllows,
  type AccessFacts,
} from "./access";

const ME = "11111111-1111-4111-8111-111111111111";
const PERSON = "5d0e7c1a-1111-4111-8111-111111111111";
const facts = (f: Partial<AccessFacts>): AccessFacts => ({ approved: true, editorRole: false, admin: false, canEditFolder: false, ...f });
const dbFacts = (f: Partial<AccessFacts>) => {
  const x = facts(f);
  db.row = { approved: x.approved, editor_role: x.editorRole, admin: x.admin, can_edit_folder: x.canEditFolder };
};

beforeEach(() => {
  db.row = null;
  db.calls = [];
  vi.clearAllMocks();
});

describe("folderOf / folderPersonId (storage.foldername)", () => {
  it("splits off the file name and only accepts a lower-case uuid as a person folder", () => {
    expect(folderOf("x.jpg")).toEqual([]);
    expect(folderOf(`${PERSON}/x.jpg`)).toEqual([PERSON]);
    expect(folderOf(`${PERSON}/sub/x.jpg`)).toEqual([PERSON, "sub"]);
    expect(folderPersonId("x.jpg")).toBeNull();
    expect(folderPersonId(`${PERSON}/x.jpg`)).toBe(PERSON);
    expect(folderPersonId(`${PERSON.toUpperCase()}/x.jpg`)).toBeNull();
    expect(folderPersonId("not-a-uuid/x.jpg")).toBeNull();
  });
});

describe("policyAllows: the six storage policies", () => {
  const root = "9f1c2d3e-0000-4000-8000-000000000000.jpg";
  const inFolder = `${PERSON}/a.jpg`;

  it("read (photos_approved_read, audio_approved_read): approved members only", () => {
    expect(policyAllows("photos", "read", root, facts({}))).toBe(true);
    expect(policyAllows("photos", "read", inFolder, facts({}))).toBe(true);
    expect(policyAllows("audio", "read", "a.mp3", facts({}))).toBe(true);
    expect(policyAllows("photos", "read", root, facts({ approved: false, admin: true, editorRole: true }))).toBe(false);
    expect(policyAllows("audio", "read", "a.mp3", facts({ approved: false }))).toBe(false);
  });

  it("photos write (photos_editor_insert): approved editor/admin; root files, or a person folder they can edit", () => {
    expect(policyAllows("photos", "write", root, facts({ editorRole: true }))).toBe(true);
    expect(policyAllows("photos", "write", inFolder, facts({ editorRole: true, canEditFolder: true }))).toBe(true);
    // Editor, but not allowed to edit that person.
    expect(policyAllows("photos", "write", inFolder, facts({ editorRole: true, canEditFolder: false }))).toBe(false);
    // A folder that isn't a person id.
    expect(policyAllows("photos", "write", "misc/a.jpg", facts({ editorRole: true, canEditFolder: true }))).toBe(false);
    expect(policyAllows("photos", "write", `${PERSON.toUpperCase()}/a.jpg`, facts({ editorRole: true, canEditFolder: true }))).toBe(false);
    // Viewer role, unapproved, or can-edit without the role.
    expect(policyAllows("photos", "write", root, facts({}))).toBe(false);
    expect(policyAllows("photos", "write", inFolder, facts({ canEditFolder: true }))).toBe(false);
    expect(policyAllows("photos", "write", root, facts({ approved: false, editorRole: true }))).toBe(false);
  });

  it("photos delete (photos_editor_delete): approved and (admin, or a person folder they can edit)", () => {
    expect(policyAllows("photos", "delete", root, facts({ admin: true }))).toBe(true);
    expect(policyAllows("photos", "delete", inFolder, facts({ admin: true }))).toBe(true);
    expect(policyAllows("photos", "delete", inFolder, facts({ canEditFolder: true }))).toBe(true);
    // Root files: admins only, even for editors.
    expect(policyAllows("photos", "delete", root, facts({ editorRole: true, canEditFolder: true }))).toBe(false);
    expect(policyAllows("photos", "delete", inFolder, facts({ editorRole: true }))).toBe(false);
    expect(policyAllows("photos", "delete", inFolder, facts({ approved: false, admin: true, canEditFolder: true }))).toBe(false);
  });

  it("audio write/delete (audio_editor_insert/delete): approved editor/admin role", () => {
    for (const action of ["write", "delete"] as const) {
      expect(policyAllows("audio", action, "a.mp3", facts({ editorRole: true }))).toBe(true);
      expect(policyAllows("audio", action, "a.mp3", facts({ admin: true }))).toBe(false);
      expect(policyAllows("audio", action, "a.mp3", facts({ approved: false, editorRole: true }))).toBe(false);
    }
  });

  it("denies unsafe names and anything unknown", () => {
    const all = facts({ editorRole: true, admin: true, canEditFolder: true });
    expect(policyAllows("photos", "read", "../x.jpg", all)).toBe(false);
    expect(policyAllows("photos", "write", `${PERSON}/../x.jpg`, all)).toBe(false);
    expect(policyAllows("photos", "list" as never, "x.jpg", all)).toBe(false);
    expect(policyAllows("backups" as never, "read", "x.jpg", all)).toBe(false);
  });
});

describe("authorized URLs: the check runs first, as the member", () => {
  it("refuses a member the policy denies and never signs anything", async () => {
    dbFacts({ approved: false });
    expect(await authorizedReadUrl(ME, "photos", "x.jpg")).toBeNull();
    dbFacts({ approved: true, editorRole: false });
    expect(await authorizedUploadUrl(ME, "photos", "x.jpg", { contentType: "image/jpeg", contentLength: 10 })).toBeNull();
    dbFacts({ approved: true, editorRole: true, canEditFolder: false });
    expect(await authorizedUploadUrl(ME, "photos", `${PERSON}/x.jpg`, { contentType: "image/jpeg", contentLength: 10 })).toBeNull();
    expect(r2.presignGet).not.toHaveBeenCalled();
    expect(r2.presignPut).not.toHaveBeenCalled();
  });

  it("denies when the member's query returns nothing", async () => {
    db.row = null;
    expect(await canAccessObject(ME, "photos", "read", "x.jpg")).toBe(false);
  });

  it("signs once allowed, passing the person folder to can_edit_person", async () => {
    dbFacts({ approved: true, editorRole: true, canEditFolder: true });
    expect(await authorizedUploadUrl(ME, "photos", `${PERSON}/x.jpg`, { contentType: "image/png", contentLength: 99 }, 120)).toBe(
      "https://r2.test/put",
    );
    expect(r2.presignPut).toHaveBeenCalledWith("photos", `${PERSON}/x.jpg`, { contentType: "image/png", contentLength: 99 }, 120);
    expect(db.calls[0].userId).toBe(ME);
    expect(db.calls[0].params).toContain(PERSON);
    expect(await authorizedReadUrl(ME, "photos", `${PERSON}/x.jpg`)).toBe("https://r2.test/get");
  });

  it("never queries for an unsafe name, and a bad session id throws instead of allowing", async () => {
    dbFacts({ approved: true, editorRole: true, admin: true, canEditFolder: true });
    expect(await canAccessObject(ME, "photos", "read", "../secret")).toBe(false);
    expect(db.calls).toHaveLength(0);
    await expect(canAccessObject("not-a-uuid", "photos", "read", "x.jpg")).rejects.toThrow();
  });

  it("deletes only when every object may be deleted", async () => {
    dbFacts({ approved: true, editorRole: true, canEditFolder: true });
    // A root file in the batch: admins only, so nothing is deleted.
    expect(await authorizedDelete(ME, "photos", [`${PERSON}/a.jpg`, "root.jpg"])).toBe(false);
    expect(r2.deleteObjects).not.toHaveBeenCalled();
    expect(await authorizedDelete(ME, "photos", [`${PERSON}/a.jpg`, `${PERSON}/a.jpg`])).toBe(true);
    expect(r2.deleteObjects).toHaveBeenCalledWith("photos", [`${PERSON}/a.jpg`]);
    r2.deleteObjects.mockResolvedValueOnce([`${PERSON}/b.jpg`]);
    expect(await authorizedDelete(ME, "photos", [`${PERSON}/b.jpg`])).toBe(false);
  });
});
