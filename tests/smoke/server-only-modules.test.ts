// @vitest-environment node
// src/lib/env.ts (every secret's name and value) and src/lib/auth/bootstrap.ts (the
// bootstrap admin credentials) must never reach a browser bundle: both start
// with `import "server-only"`, which fails the build if a client component
// imports them. No client file imports them today.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const GUARDED = ["src/lib/env.ts", "src/lib/auth/bootstrap.ts"];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe("server-only modules", () => {
  it.each(GUARDED)("%s starts with import \"server-only\"", (f) => {
    expect(readFileSync(path.join(ROOT, f), "utf8").split("\n")[0].trim()).toBe('import "server-only";');
  });

  it("no client component imports them directly", () => {
    const clientFiles = ["src/app", "src/components", "src/lib"]
      .flatMap((d) => walk(path.join(ROOT, d)))
      .map((f) => ({ f, code: readFileSync(f, "utf8") }))
      .filter(({ code }) => /^\s*["']use client["']/.test(code));
    expect(clientFiles.length).toBeGreaterThan(10);
    const offenders = clientFiles.filter(({ code }) => /from ["']@\/lib\/(env|auth\/bootstrap)["']/.test(code)).map(({ f }) => f);
    expect(offenders).toEqual([]);
  });

  it("next.config does not import them (it runs in plain Node, where server-only throws)", () => {
    expect(readFileSync(path.join(ROOT, "next.config.ts"), "utf8")).not.toMatch(/lib\/(env|auth\/bootstrap)/);
  });
});
