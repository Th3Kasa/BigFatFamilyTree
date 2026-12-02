import { describe, it, expect, vi, beforeEach } from "vitest";
import { checkJoinName, resolvePinCandidates, type PinCandidate } from "@/lib/auth/pin-resolve";
import { issueJoinTicket, JOIN_TICKET_TTL_MS, verifyJoinTicket } from "@/lib/auth/join-ticket";
import { pinSignInSchema } from "@/lib/auth/pin-validation";

// New-device sign-in by first name + PIN, against an in-memory account list and
// an atomic in-memory limiter. Real code under test: pin-session.ts, pin-resolve.ts.

const SECRET = "test-secret";
const GOOD_PIN = "4821";
const emailOf = (id: string) => `m-${id}@members.bigfatfamilytree.com.au`;

type P = PinCandidate & { first_name: string; last_name: string; login_method: "pin" };
const person = (id: string, first: string, last: string, dob: string): P => ({
  id,
  first_name: first,
  last_name: last,
  name_key: `${first} ${last}`.toLowerCase(),
  date_of_birth: dob,
  login_method: "pin",
});
const PEOPLE: P[] = [
  person("a1", "Adel", "Mansour", "1980-01-01"),
  person("s1", "Samuel", "Nassif", "1970-05-05"),
  person("s2", "Samuel", "Khoury", "1990-02-02"),
  person("r1", "Rosa", "Haddad", "2000-01-01"),
  person("r2", "Rosa", "Nassif", "2000-01-01"),
  // Joined with a first name only (it was free then), and a later Nabil who had to add a birthday.
  { id: "n1", first_name: "Nabil", last_name: "", name_key: "nabil", date_of_birth: null, login_method: "pin" },
  person("n2", "Nabil", "Saad", "1985-03-03"),
];

const counters = new Map<string, number>();
const LIMITS: Record<string, number> = { pinIp: 10_000, pinFail: 5, pinFailDay: 10, pinFirst: 20, pinFirstDay: 50, familyPin: 10, pinJoin: 5 };
const updates: Array<Record<string, unknown>> = [];
const signInCalls = { n: 0 };
const pad = vi.fn((_a: number, _b: number) => 0);

vi.mock("next/headers", () => ({ headers: async () => new Map([["x-forwarded-for", "10.0.0.1"]]) }));
vi.mock("@/lib/env", () => ({
  env: () => ({ APP_HMAC_SECRET: SECRET, PIN_PEPPER_LEGACY: "legacy-secret" }),
}));
vi.mock("@/lib/ratelimit", () => ({
  checkLimitStrict: async (key: string, id: string) => {
    const k = `${key}:${id}`;
    const used = (counters.get(k) ?? 0) + 1;
    counters.set(k, used);
    return { success: used <= LIMITS[key], unavailable: false, reset: Date.now() + 60_000, remaining: Math.max(0, LIMITS[key] - used) };
  },
  resetLimit: async (key: string, id: string) => void counters.delete(`${key}:${id}`),
}));
// The account/credential half (pin-accounts.ts) over PEOPLE: every account's
// PIN is GOOD_PIN. Each signInPinAccount call is one credential check.
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => null }));
vi.mock("@/lib/auth/pin-accounts", () => ({
  DUMMY_ID: "00000000-0000-4000-8000-000000000000",
  findPinProfileId: async (nameKey: string, dob: string) =>
    PEOPLE.find((p) => p.name_key === nameKey && p.date_of_birth === dob && p.login_method === "pin")?.id ?? null,
  listPinCandidates: async () => PEOPLE.map(({ id, first_name, name_key, date_of_birth }) => ({ id, first_name, name_key, date_of_birth })),
  accountEmail: async (id: string) => emailOf(id),
  readRoleFlags: async () => ({ role: "editor", is_super_admin: false }),
  saveBirthdayIfMissing: async (id: string, dob: string) => {
    const p = PEOPLE.find((x) => x.id === id);
    if (!p || p.date_of_birth !== null) return "skipped";
    updates.push({ date_of_birth: dob });
    return "saved";
  },
  createPinMember: async () => ({ ok: false, reason: "failed" }),
  startPinSession: async () => false,
  signInPinAccount: async (userId: string, email: string, pin: string) => {
    signInCalls.n++;
    const hit = PEOPLE.find((p) => emailOf(p.id) === email);
    return hit && hit.id === userId && pin === GOOD_PIN ? "ok" : "wrong";
  },
}));
vi.mock("@/lib/members/account-admin", () => ({ writeAudit: async () => undefined }));
vi.mock("@/lib/auth/family-pin", () => ({ getOrCreateFamilyPin: async () => "123456" }));
vi.mock("@/lib/auth/pin-device-store", () => ({
  clearDeviceCookie: async () => undefined,
  lookupRememberedDevice: async () => ({ state: "none" }),
  rememberDevice: async () => undefined,
  revokeDevices: async () => 0,
  touchDevice: async () => undefined,
}));
vi.mock("@/lib/auth/pin-lockout", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/pin-lockout")>()),
  remainingDelayMs: (a: number, b: number) => pad(a, b),
}));

const quick = (firstName: string, pin = GOOD_PIN, extra: Record<string, string> = {}) => ({ firstName, pin, ...extra });
const accountCounters = () => [...counters.keys()].filter((k) => k.startsWith("pinFail"));

beforeEach(() => {
  counters.clear();
  signInCalls.n = 0;
  updates.length = 0;
  pad.mockClear();
});

describe("resolving a first name (pure)", () => {
  it("one match, none, and the two kinds of ambiguity", () => {
    expect(resolvePinCandidates(PEOPLE, { firstName: " adel " })).toMatchObject({ kind: "one", profile: { id: "a1" } });
    expect(resolvePinCandidates(PEOPLE, { firstName: "Zed" })).toEqual({ kind: "none" });
    expect(resolvePinCandidates(PEOPLE, { firstName: "Samuel" })).toEqual({ kind: "need_birthday" });
    expect(resolvePinCandidates(PEOPLE, { firstName: "Samuel", dateOfBirth: "1990-02-02" })).toMatchObject({ kind: "one", profile: { id: "s2" } });
    expect(resolvePinCandidates(PEOPLE, { firstName: "Rosa", dateOfBirth: "2000-01-01" })).toEqual({ kind: "need_last_name" });
    expect(resolvePinCandidates(PEOPLE, { firstName: "Rosa", lastName: "Nassif", dateOfBirth: "2000-01-01" })).toMatchObject({ kind: "one", profile: { id: "r2" } });
  });
  it("a birthday given for a unique name must match", () => {
    expect(resolvePinCandidates(PEOPLE, { firstName: "Adel", dateOfBirth: "1999-09-09" })).toEqual({ kind: "none" });
  });
  it("sign-in accepts first name + PIN alone, and still the full form", () => {
    expect(pinSignInSchema.safeParse({ firstName: "Adel", pin: "4821" }).success).toBe(true);
    expect(pinSignInSchema.safeParse({ firstName: "Adel", lastName: "", dateOfBirth: "", pin: "4821" }).success).toBe(true);
    expect(pinSignInSchema.safeParse({ firstName: "Adel", lastName: "Mansour", dateOfBirth: "1980-01-01", pin: "4821" }).success).toBe(true);
    expect(pinSignInSchema.safeParse({ firstName: "Adel", dateOfBirth: "1980-02-31", pin: "4821" }).success).toBe(false);
    expect(pinSignInSchema.safeParse({ firstName: "", pin: "4821" }).success).toBe(false);
  });
});

describe("first name + PIN sign-in", () => {
  it("a unique first name signs in", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    expect(await signInWithPin(quick("adel"), "en")).toEqual({ ok: true, redirectTo: "/" });
    expect(signInCalls.n).toBe(1);
  });

  it("a wrong birthday for a unique name is a mismatch; the right one works", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    expect(await signInWithPin(quick("Adel", GOOD_PIN, { dateOfBirth: "1999-09-09" }), "en")).toMatchObject({ ok: false, code: "generic_signin" });
    expect(await signInWithPin(quick("Adel", GOOD_PIN, { dateOfBirth: "1980-01-01" }), "en")).toMatchObject({ ok: true });
  });

  it("an ambiguous name asks for the birthday WITHOUT trying any PIN or touching an account lock", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    const r = await signInWithPin(quick("Samuel"), "en");
    expect(r).toMatchObject({ ok: false, code: "need_birthday" });
    expect(r.ok === false && r.error).toBe("We need your birthday too, as more than one person has this name.");
    expect(signInCalls.n).toBe(0);
    expect(accountCounters()).toEqual([]);
  });

  it("ambiguous name + birthday signs in", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    expect(await signInWithPin(quick("Samuel", GOOD_PIN, { dateOfBirth: "1970-05-05" }), "en")).toMatchObject({ ok: true });
    expect(await signInWithPin(quick("Samuel", GOOD_PIN, { dateOfBirth: "1990-02-02" }), "en")).toMatchObject({ ok: true });
  });

  it("same first name and birthday asks for the last name (no PIN tried), then signs in", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    expect(await signInWithPin(quick("Rosa", GOOD_PIN, { dateOfBirth: "2000-01-01" }), "en")).toMatchObject({ ok: false, code: "need_last_name" });
    expect(signInCalls.n).toBe(0);
    expect(accountCounters()).toEqual([]);
    expect(await signInWithPin(quick("Rosa", GOOD_PIN, { dateOfBirth: "2000-01-01", lastName: "Haddad" }), "en")).toMatchObject({ ok: true });
  });

  it("no match gives the generic message after a dummy attempt", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    expect(await signInWithPin(quick("Zed"), "en")).toMatchObject({ ok: false, code: "generic_signin" });
    expect(signInCalls.n).toBe(1);
  });

  it("response-time padding runs on every path", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    const paths: Array<() => Promise<unknown>> = [
      () => signInWithPin(quick("Adel"), "en"), // success
      () => signInWithPin(quick("Adel", "9999"), "en"), // wrong PIN
      () => signInWithPin(quick("Zed"), "en"), // no match
      () => signInWithPin(quick("Samuel"), "en"), // need_birthday
      () => signInWithPin(quick("Rosa", GOOD_PIN, { dateOfBirth: "2000-01-01" }), "en"), // need_last_name
    ];
    for (const run of paths) {
      counters.clear();
      pad.mockClear();
      await run();
      expect(pad).toHaveBeenCalled();
    }
    // Refused by a limiter: also padded.
    counters.clear();
    for (let i = 0; i < 21; i++) await signInWithPin(quick("Samuel"), "en");
    pad.mockClear();
    expect(await signInWithPin(quick("Samuel"), "en")).toMatchObject({ ok: false, code: "locked" });
    expect(pad).toHaveBeenCalled();
  });
});

describe("limits on the first-name path", () => {
  it("20 tries / 15 minutes per first name, counted for need_birthday too, then refused", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    for (let i = 0; i < 20; i++) expect(await signInWithPin(quick("Samuel"), "en")).toMatchObject({ code: "need_birthday" });
    expect(await signInWithPin(quick("Samuel"), "en")).toMatchObject({ ok: false, code: "locked" });
    // Even with a good birthday and PIN, nothing reaches Supabase while it is limited.
    expect(await signInWithPin(quick("Samuel", GOOD_PIN, { dateOfBirth: "1970-05-05" }), "en")).toMatchObject({ ok: false, code: "locked" });
    expect(signInCalls.n).toBe(0);
    // Another first name has its own budget; spelling variants share this one.
    expect(await signInWithPin(quick("Adel"), "en")).toMatchObject({ ok: true });
    expect(await signInWithPin(quick("  SAMUEL "), "en")).toMatchObject({ ok: false, code: "locked" });
  });

  it("50 tries / day per first name", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    for (let i = 0; i < 50; i++) {
      for (const k of [...counters.keys()]) if (k.startsWith("pinFirst:")) counters.delete(k); // 15 minutes pass
      expect(await signInWithPin(quick("Samuel"), "en")).toMatchObject({ code: "need_birthday" });
    }
    for (const k of [...counters.keys()]) if (k.startsWith("pinFirst:")) counters.delete(k);
    expect(await signInWithPin(quick("Samuel"), "en")).toMatchObject({ ok: false, code: "locked_day" });
  });

  it("need_birthday never uses up an account's lockout", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    for (let i = 0; i < 10; i++) await signInWithPin(quick("Samuel"), "en");
    expect(accountCounters()).toEqual([]);
    expect(await signInWithPin(quick("Samuel", GOOD_PIN, { dateOfBirth: "1970-05-05" }), "en")).toMatchObject({ ok: true });
  });

  it("the account lockout is shared between first-name and full-form sign-ins", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    const full = (pin: string) => ({ firstName: "Adel", lastName: "Mansour", dateOfBirth: "1980-01-01", pin });
    await signInWithPin(quick("Adel", "1111"), "en");
    await signInWithPin(full("2222"), "en");
    await signInWithPin(quick("Adel", "3333"), "en");
    await signInWithPin(full("4444"), "en");
    expect(await signInWithPin(quick("Adel", "5555"), "en")).toMatchObject({ ok: false, code: "locked" });
    expect(signInCalls.n).toBe(5);
    expect(await signInWithPin(full(GOOD_PIN), "en")).toMatchObject({ ok: false, code: "locked" });
    expect(await signInWithPin(quick("Adel"), "en")).toMatchObject({ ok: false, code: "locked" });
    expect(signInCalls.n).toBe(5);
  });
});

describe("members who joined without a birthday", () => {
  it("resolve by first name; a birthday nobody has falls back to the one without a birthday", () => {
    expect(resolvePinCandidates(PEOPLE, { firstName: "Nabil" })).toEqual({ kind: "need_birthday" });
    expect(resolvePinCandidates(PEOPLE, { firstName: "Nabil", dateOfBirth: "1985-03-03" })).toMatchObject({ kind: "one", profile: { id: "n2" } });
    expect(resolvePinCandidates(PEOPLE, { firstName: "Nabil", dateOfBirth: "1960-06-06" })).toMatchObject({ kind: "one", profile: { id: "n1" } });
    const alone = PEOPLE.filter((p) => p.id === "n1");
    expect(resolvePinCandidates(alone, { firstName: "nabil" })).toMatchObject({ kind: "one", profile: { id: "n1" } });
  });

  it("sign in with first name + birthday + PIN; a wrong PIN is the generic mismatch", async () => {
    const { signInWithPin } = await import("@/lib/auth/pin-session");
    expect(await signInWithPin(quick("Nabil", GOOD_PIN, { dateOfBirth: "1960-06-06" }), "en")).toMatchObject({ ok: true });
    // The birthday is kept, so the fallback is used only once.
    expect(updates).toContainEqual({ date_of_birth: "1960-06-06" });
    expect(await signInWithPin(quick("Nabil", "9999", { dateOfBirth: "1960-06-06" }), "en")).toMatchObject({ ok: false, code: "generic_signin" });
  });
});

describe("join: is this first name free?", () => {
  it("free, needs a birthday, or taken by someone with the same birthday", () => {
    expect(checkJoinName(PEOPLE, "Zed")).toEqual({ kind: "free" });
    expect(checkJoinName(PEOPLE, " adel ")).toEqual({ kind: "need_birthday" });
    expect(checkJoinName(PEOPLE, "Samuel", "1999-01-01")).toEqual({ kind: "free" });
    expect(checkJoinName(PEOPLE, "Samuel", "1970-05-05")).toEqual({ kind: "taken" });
    expect(checkJoinName(PEOPLE, "Nabil")).toEqual({ kind: "need_birthday" });
  });
});

describe("join ticket", () => {
  const now = 1_800_000_000_000;
  it("is valid for 30 minutes with the same family PIN and secret", () => {
    const ticket = issueJoinTicket("123456", SECRET, now);
    expect(verifyJoinTicket(ticket, "123456", SECRET, now)).toBe(true);
    expect(verifyJoinTicket(ticket, "123456", SECRET, now + JOIN_TICKET_TTL_MS - 1)).toBe(true);
    expect(verifyJoinTicket(ticket, "123456", SECRET, now + JOIN_TICKET_TTL_MS)).toBe(false);
  });
  it("dies when the family PIN changes, and cannot be forged or stretched", () => {
    const ticket = issueJoinTicket("123456", SECRET, now);
    const [exp, sig] = ticket.split(".");
    expect(verifyJoinTicket(ticket, "654321", SECRET, now)).toBe(false);
    expect(verifyJoinTicket(ticket, "123456", "other-secret", now)).toBe(false);
    expect(verifyJoinTicket(`${Number(exp) + 60_000}.${sig}`, "123456", SECRET, now)).toBe(false);
    expect(verifyJoinTicket(`${exp}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`, "123456", SECRET, now)).toBe(false);
    expect(verifyJoinTicket("", "123456", SECRET, now)).toBe(false);
    expect(verifyJoinTicket("garbage", "123456", SECRET, now)).toBe(false);
  });
});

describe("join steps on the server", () => {
  it("the family PIN step gives a ticket only for the right PIN", async () => {
    const { checkFamilyPinForJoin } = await import("@/lib/auth/pin-session");
    expect(await checkFamilyPinForJoin("111111", "en")).toMatchObject({ ok: false, code: "family_pin_wrong" });
    expect(await checkFamilyPinForJoin("12345", "en")).toMatchObject({ ok: false, code: "family_pin_format" });
    const res = await checkFamilyPinForJoin("123456", "en");
    expect(res.ok && verifyJoinTicket(res.ticket, "123456", SECRET)).toBe(true);
    // Signed with APP_HMAC_SECRET only: the pre-migration key does not verify it.
    expect(res.ok && verifyJoinTicket(res.ticket, "123456", "legacy-secret")).toBe(false);
  });

  it("a ticket signed with the old (pre-migration) key is refused by the next steps", async () => {
    const { checkJoinFirstName } = await import("@/lib/auth/pin-session");
    const old = issueJoinTicket("123456", "legacy-secret");
    expect(await checkJoinFirstName({ ticket: old, firstName: "Zed" }, "en")).toMatchObject({ ok: false, code: "join_expired" });
  });

  it("the family PIN step is capped at 10 tries per connection", async () => {
    const { checkFamilyPinForJoin } = await import("@/lib/auth/pin-session");
    for (let i = 0; i < 10; i++) await checkFamilyPinForJoin("111111", "en");
    expect(await checkFamilyPinForJoin("123456", "en")).toMatchObject({ ok: false, code: "too_many_ip" });
  });

  it("the first-name step needs a valid ticket, then says whether a birthday is needed", async () => {
    const { checkJoinFirstName } = await import("@/lib/auth/pin-session");
    expect(await checkJoinFirstName({ ticket: "nope", firstName: "Zed" }, "en")).toMatchObject({ ok: false, code: "join_expired" });
    expect(await checkJoinFirstName({ ticket: undefined, firstName: "Zed" }, "en")).toMatchObject({ ok: false, code: "join_expired" });
    const ticket = issueJoinTicket("123456", SECRET);
    expect(await checkJoinFirstName({ ticket, firstName: "Zed" }, "en")).toEqual({ ok: true, needBirthday: false });
    expect(await checkJoinFirstName({ ticket, firstName: "samuel" }, "en")).toEqual({ ok: true, needBirthday: true });
  });

  it("join re-checks the ticket and the name rules before creating anything", async () => {
    const { joinWithPin } = await import("@/lib/auth/pin-session");
    const ticket = issueJoinTicket("123456", SECRET);
    const base = { ticket, firstName: "Samuel", birthYear: "1970", pin: "4821", pinConfirm: "4821" };
    expect(await joinWithPin({ ...base, ticket: issueJoinTicket("999999", SECRET) }, "en")).toMatchObject({ ok: false, code: "join_expired" });
    expect(await joinWithPin(base, "en")).toMatchObject({ ok: false, code: "join_need_birthday" });
    expect(await joinWithPin({ ...base, dateOfBirth: "1970-05-05" }, "en")).toMatchObject({ ok: false, code: "duplicate" });
  });
});
