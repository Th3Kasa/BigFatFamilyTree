import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: {
    environment: "happy-dom",
    globals: false,
    exclude: ["**/node_modules/**", "**/.next/**", "**/.claude/worktrees/**"],
  },
  resolve: {
    alias: {
      // tests/ stays at the root: "@/tests/..." must resolve there, not under src/
      "@/tests": path.resolve(__dirname, "tests"),
      "@": path.resolve(__dirname, "src"),
      "server-only": path.resolve(__dirname, "tests/stubs/server-only.ts"),
    },
  },
});
