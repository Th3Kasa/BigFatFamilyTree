// The Drive connection row is server-only: read and written with the service role.
import "server-only";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "./crypto";

vi.mock("server-only", () => ({}));

const KEY = Buffer.alloc(32, 7).toString("base64");
const ADMIN = "11111111-1111-4111-8111-111111111111";

const state = {
  row: null as null | Record<string, unknown>,
  fail: false,
  actors: [] as Array<string | null>,
  statements: [] as string[],
};

// Records each statement Drizzle builds; selects answer with the one row.
vi.mock("@/lib/db/service", () => ({
  withService: async (actor: string | null, fn: (tx: unknown) => Promise<unknown>) => {
    state.actors.push(actor);
    if (state.fail) throw Object.assign(new Error("Failed query"), { cause: { code: "57P01", message: "terminating connection" } });
    const chain = (kind: string) => {
      const q: Record<string, unknown> = {};
      for (const k of ["from", "where", "values", "onConflictDoUpdate"]) q[k] = () => q;
      q.limit = async () => (state.row ? [state.row] : []);
      q.then = (res: (v: unknown) => unknown) => {
        state.statements.push(kind);
        return Promise.resolve([]).then(res);
      };
      return q;
    };
    return fn({ select: () => chain("select"), delete: () => chain("delete"), insert: () => chain("insert") });
  },
}));

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}", { status: 200 }));
const { driveReady, driveStatus, disconnect } = await import("./client");

beforeEach(() => {
  vi.stubEnv("GOOGLE_CLIENT_ID", "cid");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "secret");
  vi.stubEnv("DRIVE_TOKEN_KEY", KEY);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  state.row = null;
  state.fail = false;
  state.actors = [];
  state.statements = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Drive connection (service role)", () => {
  it("driveReady: false when not configured, not connected, or the database is down", async () => {
    vi.stubEnv("DRIVE_TOKEN_KEY", "");
    expect(await driveReady()).toBe(false);
    expect(state.actors).toEqual([]);
    vi.stubEnv("DRIVE_TOKEN_KEY", KEY);
    expect(await driveReady()).toBe(false);
    state.fail = true;
    expect(await driveReady()).toBe(false);
    state.fail = false;
    state.row = { id: 1 };
    expect(await driveReady()).toBe(true);
  });

  it("driveStatus: not-connected without a row (or when it can't be read)", async () => {
    expect(await driveStatus()).toEqual({ state: "not-connected" });
    state.fail = true;
    expect(await driveStatus()).toEqual({ state: "not-connected" });
  });

  it("disconnect: revokes Google's token, then deletes the row as the acting admin", async () => {
    state.row = { refresh_token_enc: encryptToken("refresh-token", KEY) };
    await disconnect(ADMIN);
    expect(fetchMock.mock.calls[0][0]).toMatch(/^https:\/\/oauth2\.googleapis\.com\/revoke\?token=refresh-token$/);
    expect(state.statements).toEqual(["delete"]);
    expect(state.actors).toEqual([ADMIN, ADMIN]);
  });

  it("disconnect never throws when the database is down", async () => {
    state.fail = true;
    await expect(disconnect()).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
