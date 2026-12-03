// @vitest-environment node
// ensureBootstrapUser: a fail-closed per-IP limit runs BEFORE the allowlist is
// checked; over the limit (or Upstash down) is the same generic failure.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  ip: "203.0.113.7",
  limit: { success: true, unavailable: false, reset: 0, remaining: 9 },
  checkLimitStrict: vi.fn(),
  isBootstrapAdmin: vi.fn((email: string) => email === "owner@example.com"),
  countAdmins: vi.fn(async () => 0 as number | null),
  promoteIfNoAdmins: vi.fn(async () => true),
  withService: vi.fn(async () => "11111111-1111-4111-8111-111111111111"),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": `${m.ip}, 10.0.0.1` }),
}));
vi.mock("@/lib/ratelimit", () => ({
  checkLimitStrict: (...a: unknown[]) => (m.checkLimitStrict(...a), m.limit),
}));
vi.mock("@/lib/auth/bootstrap", () => ({
  isBootstrapAdmin: (e: string) => m.isBootstrapAdmin(e),
  bootstrapPasswordFor: () => null,
}));
vi.mock("@/lib/auth/bootstrap-admin", () => ({
  BOOTSTRAP_FAILED: "Sign-in failed",
  countAdmins: m.countAdmins,
  promoteIfNoAdmins: m.promoteIfNoAdmins,
}));
vi.mock("@/lib/db/service", () => ({ withService: m.withService }));
vi.mock("@/lib/auth/password", () => ({ hashPassword: async () => "hash" }));
vi.mock("@/lib/auth/credentials", () => ({ writeCredentialHash: async () => {} }));

const { ensureBootstrapUser } = await import("./actions");

const FAILED = { ok: false, error: "Sign-in failed" };
const ipKey = (ip: string) => createHash("sha256").update(`ip:${ip}`).digest("hex");

beforeEach(() => {
  vi.clearAllMocks();
  m.ip = "203.0.113.7";
  m.limit = { success: true, unavailable: false, reset: 0, remaining: 9 };
  m.countAdmins.mockResolvedValue(0);
  m.promoteIfNoAdmins.mockResolvedValue(true);
});

describe("ensureBootstrapUser rate limit", () => {
  it("takes one strict token per hashed client IP before the allowlist check", async () => {
    expect(await ensureBootstrapUser("someone@example.com")).toEqual(FAILED);
    expect(m.checkLimitStrict).toHaveBeenCalledWith("bootstrap", ipKey("203.0.113.7"));
    expect(JSON.stringify(m.checkLimitStrict.mock.calls)).not.toContain("203.0.113.7");
    expect(m.checkLimitStrict.mock.invocationCallOrder[0]).toBeLessThan(m.isBootstrapAdmin.mock.invocationCallOrder[0]);
  });

  it("over the limit: the generic failure, the allowlist and database never touched", async () => {
    m.limit = { success: false, unavailable: false, reset: 0, remaining: 0 };
    expect(await ensureBootstrapUser("owner@example.com")).toEqual(FAILED);
    expect(m.isBootstrapAdmin).not.toHaveBeenCalled();
    expect(m.countAdmins).not.toHaveBeenCalled();
    expect(m.withService).not.toHaveBeenCalled();
  });

  it("Upstash unreachable: fails closed with the same generic failure", async () => {
    m.limit = { success: false, unavailable: true, reset: 0, remaining: 0 };
    expect(await ensureBootstrapUser("owner@example.com")).toEqual(FAILED);
    expect(m.isBootstrapAdmin).not.toHaveBeenCalled();
    expect(m.withService).not.toHaveBeenCalled();
  });

  it("under the limit, the configured first admin is still created while no admin exists", async () => {
    expect(await ensureBootstrapUser("Owner@Example.com ")).toEqual({ ok: true });
    expect(m.withService).toHaveBeenCalledOnce();
    expect(m.promoteIfNoAdmins).toHaveBeenCalledOnce();
  });

  it("once an admin exists it is still the generic failure", async () => {
    m.countAdmins.mockResolvedValue(1);
    expect(await ensureBootstrapUser("owner@example.com")).toEqual(FAILED);
    expect(m.withService).not.toHaveBeenCalled();
  });
});
