// @vitest-environment node
// Server logs never carry a raw error object or a raw error message: Drizzle's
// message is "Failed query: … params: …" (bound values such as password
// hashes and ids), and Upstash/Resend errors can carry request details. Server
// code logs errorMessage(e) from src/lib/db/errors (or err.message in the rate
// limiter) instead. Client components ("use client") are out of scope.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

const isClient = (code: string) => /^\s*(\/\/[^\n]*\n\s*)*["']use client["']/.test(code);

const serverFiles = [...walk(path.join(ROOT, "src/lib")), ...walk(path.join(ROOT, "src/app")), path.join(ROOT, "src/middleware.ts")]
  .map((f) => ({ f: path.relative(ROOT, f), code: readFileSync(f, "utf8") }))
  .filter(({ code }) => !isClient(code));

/** `console.x(…, e)`: an error object passed as is. */
const RAW_ERROR_ARG = /console\.\w+\(.*,\s*(e|err|error|\w+Err|\w+Error)\s*\)/;
/** `e instanceof Error ? e.message : e`: the whole Drizzle message, or the raw value. */
const RAW_MESSAGE = /console\.\w+\(.*\b(\w+) instanceof Error \? \1\.message : \1\b/;

describe("server log hygiene", () => {
  it("scans the server code", () => {
    expect(serverFiles.length).toBeGreaterThan(50);
    expect(serverFiles.some(({ f }) => f.replace(/\\/g, "/") === "src/lib/members/checklist-data.ts")).toBe(true);
  });

  it("no console call logs a raw error object or a raw error message", () => {
    const offenders: string[] = [];
    for (const { f, code } of serverFiles) {
      code.split("\n").forEach((line, i) => {
        if (RAW_ERROR_ARG.test(line) || RAW_MESSAGE.test(line)) offenders.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("the patterns catch what they are meant to", () => {
    expect(RAW_ERROR_ARG.test('console.error("[checklist] failed:", e);')).toBe(true);
    expect(RAW_ERROR_ARG.test('console.error(`[ratelimit] "${key}" check failed`, err);')).toBe(true);
    expect(RAW_MESSAGE.test('console.error("[x] failed:", e instanceof Error ? e.message : e);')).toBe(true);
    expect(RAW_ERROR_ARG.test('console.error("[x] failed:", errorMessage(e));')).toBe(false);
    expect(RAW_MESSAGE.test('console.error("[x]", err instanceof Error ? err.message : "unknown");')).toBe(false);
  });
});
