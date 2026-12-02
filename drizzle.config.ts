import { defineConfig } from "drizzle-kit";

// drizzle-kit only (pull / generate / migrate). It connects as app_migrator on
// the DIRECT (unpooled) endpoint; the running app never reads this variable.
//
//   DATABASE_URL_MIGRATE=… npx drizzle-kit pull      # reconcile lib/db/schema.ts
//   DATABASE_URL_MIGRATE=… npx drizzle-kit generate  # new SQL migration in drizzle/
//
// RLS policies, SQL functions and triggers are maintained as SQL (see
// db/bootstrap/), so roles/policies are not managed from here.
const url = process.env.DATABASE_URL_MIGRATE;
if (!url) throw new Error("DATABASE_URL_MIGRATE is not set (direct connection, role app_migrator).");

export default defineConfig({
  dialect: "postgresql",
  schema: "./lib/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url },
  schemaFilter: ["public"],
  // Keep snake_case column names as property names on pull (the app reads rows by column name).
  introspect: { casing: "preserve" },
  strict: true,
  verbose: false,
});
