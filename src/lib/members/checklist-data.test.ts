// @vitest-environment node
// loadProfileChecklist never throws, and when it fails it logs the Postgres
// code + message only: never Drizzle's "Failed query … params: …" text.
import { beforeEach, describe, expect, it, vi } from "vitest";

const inSavepoint = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/result", () => ({ inSavepoint }));

const { loadProfileChecklist } = await import("./checklist-data");

const ME = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  inSavepoint.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("loadProfileChecklist failure logging", () => {
  it("returns null and logs code + message, not the bound parameters or the error object", async () => {
    const pg = Object.assign(new Error("permission denied for table profiles"), { code: "42501" });
    const drizzle = Object.assign(new Error(`Failed query: select … where id = $1\nparams: ${ME},secret-value`), { cause: pg });
    inSavepoint.mockRejectedValueOnce(drizzle);

    expect(await loadProfileChecklist({} as never, ME)).toBeNull();

    const calls = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(["[checklist] failed:", "42501: permission denied for table profiles"]);
    expect(calls[0]).not.toContain(drizzle);
    expect(calls.flat().join(" ")).not.toContain("secret-value");
  });

  it("a non-database failure logs only the first line of its message", async () => {
    inSavepoint.mockRejectedValueOnce(new Error("boom\nparams: secret-value"));
    expect(await loadProfileChecklist({} as never, ME)).toBeNull();
    const logged = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().join(" ");
    expect(logged).toContain("boom");
    expect(logged).not.toContain("secret-value");
  });
});
