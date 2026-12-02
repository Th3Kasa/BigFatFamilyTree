import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { pgFailure, scriptedTx } from "@/tests/stubs/fake-tx";

const ME = "11111111-1111-4111-8111-111111111111";
const P1 = "22222222-2222-4222-8222-222222222222";

const m = vi.hoisted(() => ({
  reads: {} as Record<string, Array<unknown[] | Error>>,
  actors: [] as Array<string | null>,
}));

const render = (q: unknown) => new PgDialect().sqlToQuery(q as SQL);

// Each read is its own service-role transaction with no acting user.
vi.mock("@/lib/db/service", () => ({
  withService: async (actor: string | null, fn: (tx: unknown) => Promise<unknown>) => {
    m.actors.push(actor);
    const { tx } = scriptedTx({ render, reads: m.reads, shareQueues: true });
    return fn(tx);
  },
}));

import { notifyAdminsOfRequest, notifyMemberApproved } from "./email";

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}", { status: 200 }));
const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as { to: string[]; subject: string });

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("RESEND_API_KEY", "re_test");
  fetchMock.mockClear();
  m.actors = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("notifyAdminsOfRequest", () => {
  it("emails every admin with an address, naming the member and the person they picked", async () => {
    m.reads = {
      people: [[{ given_en: "Omar", given_ar: null, family_name_en: "Morkos", family_name_ar: null }]],
      profiles: [[{ email: "a@x.test" }, { email: null }, { email: "b@x.test" }], [{ full_name: "Mona M", display_name: null, email: "m@x.test" }]],
    };
    await notifyAdminsOfRequest({ profileId: ME, personId: P1 });
    expect(sent().map((e) => e.to)).toEqual([["a@x.test", "b@x.test"]]);
    expect(m.actors.every((a) => a === null)).toBe(true);
  });

  it("a failed lookup sends nothing and never throws", async () => {
    m.reads = { profiles: [pgFailure(), pgFailure()] };
    await expect(notifyAdminsOfRequest({ profileId: ME, personId: null })).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("notifyMemberApproved", () => {
  it("emails the member at their address; nothing without one", async () => {
    m.reads = { profiles: [[{ email: "m@x.test", full_name: "Mona", display_name: null }]] };
    await notifyMemberApproved(ME, "en");
    expect(sent().map((e) => e.to)).toEqual([["m@x.test"]]);
    fetchMock.mockClear();
    m.reads = { profiles: [[{ email: null, full_name: "Mona", display_name: null }]] };
    await notifyMemberApproved(ME, "ar");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
