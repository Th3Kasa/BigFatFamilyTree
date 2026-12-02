// Gives the app's login roles fresh random passwords on one Neon branch and
// writes the ready-to-use connection strings to a git-ignored file
// (.env.neon.<target>.local). Prints role names only, never a password.
//
//   node --env-file=.env.migration.local ops/migrate/set-role-passwords.mjs rehearsal
//   node --env-file=.env.migration.local ops/migrate/set-role-passwords.mjs prod
//
// Run after the db-migrate workflow has created the roles on that branch.
// Re-running rotates every password (update Vercel/GitHub afterwards).
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import pg from "pg";

const target = process.argv[2];
const ownerUrl = { rehearsal: process.env.NEON_REHEARSAL_URL, prod: process.env.NEON_PROD_URL }[target];
if (!ownerUrl) {
  console.error("usage: set-role-passwords.mjs rehearsal|prod (with NEON_REHEARSAL_URL / NEON_PROD_URL set)");
  process.exit(1);
}

const direct = new URL(ownerUrl);
if (direct.hostname.includes("-pooler.")) direct.hostname = direct.hostname.replace("-pooler.", ".");
const pooled = new URL(direct);
pooled.hostname = pooled.hostname.replace(/^([^.]+)\./, "$1-pooler.");

const ROLES = {
  app_login: { env: "DATABASE_URL", url: pooled },
  app_service: { env: "DATABASE_URL_SERVICE", url: pooled },
  app_migrator: { env: "DATABASE_URL_MIGRATE", url: direct },
  app_backup: { env: "NEON_BACKUP_URL", url: direct },
};

const client = new pg.Client({ connectionString: direct.toString(), ssl: { rejectUnauthorized: true } });
await client.connect();
const lines = [
  `# Neon ${target}: app connection strings. Git-ignored. Generated ${new Date().toISOString()}.`,
  "# Copy into Vercel (DATABASE_URL, DATABASE_URL_SERVICE) and GitHub secrets (NEON_BACKUP_URL).",
];
try {
  for (const [role, { env, url }] of Object.entries(ROLES)) {
    const exists = await client.query("select 1 from pg_roles where rolname = $1", [role]);
    if (exists.rowCount !== 1) throw new Error(`role ${role} does not exist on ${target}; run the db-migrate workflow first`);
    const password = randomBytes(32).toString("base64url");
    // ALTER ROLE takes no bind parameters; the role name is a fixed identifier
    // from this file and the password is base64url (no quotes possible).
    await client.query(`alter role ${role} with password '${password}'`);
    const u = new URL(url);
    u.username = role;
    u.password = password;
    u.searchParams.set("sslmode", "require");
    u.searchParams.set("channel_binding", "require");
    lines.push(`${env}=${u.toString()}`);
    console.log(`set password for ${role}`);
  }
} finally {
  await client.end();
}
const file = `.env.neon.${target}.local`;
writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
console.log(`wrote ${file}`);
