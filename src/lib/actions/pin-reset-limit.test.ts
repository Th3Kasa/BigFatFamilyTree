// @vitest-environment node
// resetMemberPin (src/lib/actions/pin.ts): the per-admin limit fails CLOSED when
// Upstash is unreachable (a credential write), and nothing is read or written.
import { beforeEach, describe, expect, it, vi } from "vitest";

const ADMIN = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";

const m = vi.hoisted(() => ({
  lang: "en" as "en" | "ar",
  limit: { success: true, unavailable: false, reset: 0, remaining: 5 },
  checkLimitStrict: vi.fn(),
  readPinResetTarget: vi.fn(),
  resetPinByAdmin: vi.fn(async () => {}),
  revokeDevices: vi.fn(async () => {}),
  clearPinLockout: vi.fn(async () => {}),
  writeAudit: vi.fn(async () => {}),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/lang/server", () => ({ getLang: async () => m.lang }));
vi.mock("@/lib/ratelimit", () => ({
  checkLimitStrict: (...a: unknown[]) => (m.checkLimitStrict(...a), m.limit),
}));
vi.mock("@/lib/members/auth", () => ({
  getAdminContext: async () => ({ userId: ADMIN, isSuperAdmin: false }),
  getSuperAdminContext: async () => null,
}));
vi.mock("@/lib/members/account-admin", () => ({ writeAudit: m.writeAudit }));
vi.mock("@/lib/auth/family-pin", () => ({ rotateFamilyPin: async () => "000000" }));
vi.mock("@/lib/auth/pin-accounts", () => ({ readPinResetTarget: m.readPinResetTarget, resetPinByAdmin: m.resetPinByAdmin }));
vi.mock("@/lib/auth/pin-session", () => ({
  changeOwnPin: vi.fn(),
  checkFamilyPinForJoin: vi.fn(),
  checkJoinFirstName: vi.fn(),
  clearPinLockout: m.clearPinLockout,
  joinWithPin: vi.fn(),
  pinAccountLockId: (k: string) => `lock:${k}`,
  signInWithDevice: vi.fn(),
  signInWithPin: vi.fn(),
}));
vi.mock("@/lib/auth/pin-device-store", () => ({ forgetCurrentDevice: vi.fn(), revokeDevices: m.revokeDevices }));
vi.mock("@/lib/auth/pin-setup-session", () => ({ setUpOwnPin: vi.fn() }));

const { resetMemberPin } = await import("./pin");

beforeEach(() => {
  vi.clearAllMocks();
  m.lang = "en";
  m.limit = { success: true, unavailable: false, reset: 0, remaining: 5 };
  m.readPinResetTarget.mockResolvedValue({
    id: MEMBER,
    role: "viewer",
    is_super_admin: false,
    login_method: "pin",
    name_key: "sam|doe",
    date_of_birth: null,
    full_name: "Sam Doe",
  });
});

describe("resetMemberPin rate limit", () => {
  it("uses the fail-closed limiter, per admin", async () => {
    const r = await resetMemberPin({ profileId: MEMBER });
    expect(r).toMatchObject({ ok: true, data: { pin: expect.stringMatching(/^\d{4}$/) } });
    expect(m.checkLimitStrict).toHaveBeenCalledWith("generic", `reset-pin:${ADMIN}`);
    expect(m.resetPinByAdmin).toHaveBeenCalledOnce();
  });

  it("Upstash unreachable: the busy message, nothing read or reset", async () => {
    m.limit = { success: false, unavailable: true, reset: 0, remaining: 0 };
    expect(await resetMemberPin({ profileId: MEMBER })).toEqual({ ok: false, error: "Please try again shortly." });
    m.lang = "ar";
    expect(await resetMemberPin({ profileId: MEMBER })).toEqual({ ok: false, error: "يرجى المحاولة مرة أخرى بعد قليل." });
    expect(m.readPinResetTarget).not.toHaveBeenCalled();
    expect(m.resetPinByAdmin).not.toHaveBeenCalled();
    expect(m.revokeDevices).not.toHaveBeenCalled();
    expect(m.writeAudit).not.toHaveBeenCalled();
  });

  it("over the limit: too many requests, nothing read or reset", async () => {
    m.limit = { success: false, unavailable: false, reset: 0, remaining: 0 };
    expect(await resetMemberPin({ profileId: MEMBER })).toEqual({ ok: false, error: "Too many requests. Please wait a moment." });
    expect(m.readPinResetTarget).not.toHaveBeenCalled();
    expect(m.resetPinByAdmin).not.toHaveBeenCalled();
  });
});
