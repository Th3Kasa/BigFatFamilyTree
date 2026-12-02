import { beforeEach, describe, expect, it, vi } from "vitest";
import { notFound, redirect } from "next/navigation";

const withUser = vi.fn();
vi.mock("@/lib/db/client", () => ({ withUser }));

const { firstOrNull, memberRead, softRead } = await import("./read");

const ME = "11111111-1111-4111-8111-111111111111";
const pgDenied = Object.assign(new Error("permission denied for table people"), { code: "42501" });

beforeEach(() => {
  withUser.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("softRead (supabase-js never threw)", () => {
  it("returns what the read returns", async () => {
    expect(await softRead("t", async () => [1, 2], [])).toEqual([1, 2]);
  });

  it("gives the fallback on a database error and logs only code + message", async () => {
    const wrapped = Object.assign(new Error("Failed query: select … params: secret-value"), { cause: pgDenied });
    expect(await softRead("people", async () => Promise.reject(wrapped), null)).toBeNull();
    const logged = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().join(" ");
    expect(logged).toContain("42501");
    expect(logged).not.toContain("secret-value");
  });

  it("gives the fallback on a connection error", async () => {
    expect(await softRead("x", async () => Promise.reject(new Error("socket closed")), 0)).toBe(0);
  });

  it("lets redirect() and notFound() through instead of swallowing them", async () => {
    await expect(softRead("x", async () => redirect("/?tour=1"), null)).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT"),
    });
    await expect(
      softRead("x", async () => {
        notFound();
      }, null),
    ).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });
});

describe("memberRead", () => {
  it("runs as the member, in its own withUser transaction, and passes the id on", async () => {
    const tx = { marker: "tx" };
    withUser.mockImplementation(async (id: string, fn: (t: unknown) => Promise<unknown>) => fn(tx));
    const seen: unknown[] = [];
    const out = await memberRead(ME, "t", async (t, id) => (seen.push(t, id), "rows"), null);
    expect(out).toBe("rows");
    expect(withUser).toHaveBeenCalledTimes(1);
    expect(withUser.mock.calls[0][0]).toBe(ME);
    expect(seen).toEqual([tx, ME]);
  });

  it("signed out: no query at all, the empty value anon used to get", async () => {
    const fn = vi.fn();
    expect(await memberRead(null, "t", fn, [])).toEqual([]);
    expect(await memberRead(undefined, "t", fn, null)).toBeNull();
    expect(await memberRead("", "t", fn, 0)).toBe(0);
    expect(fn).not.toHaveBeenCalled();
    expect(withUser).not.toHaveBeenCalled();
  });

  it("a failed transaction gives the fallback", async () => {
    withUser.mockRejectedValue(pgDenied);
    expect(await memberRead(ME, "t", async () => "never", "fallback")).toBe("fallback");
  });
});

describe("firstOrNull (.single() / .maybeSingle())", () => {
  it("one row -> the row; none or several -> null", () => {
    expect(firstOrNull([{ id: 1 }])).toEqual({ id: 1 });
    expect(firstOrNull([])).toBeNull();
    expect(firstOrNull([{ id: 1 }, { id: 2 }])).toBeNull();
  });
});
