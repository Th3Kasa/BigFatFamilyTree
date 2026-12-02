// Validates connection URIs BEFORE any Postgres tool sees them. pg_dump/psql
// echo the part of a malformed URI they choke on (a password fragment once
// ended up in a public Actions log), so a bad value must be caught here, and
// this script never prints a value: only the variable name and the rule broken.
//
//   node ops/migrate/check-urls.mjs SUPABASE_DB_URL MIGRATE_TARGET_URL
const STRICT =
  /^postgres(?:ql)?:\/\/([^:@/?#\s]+):([^@/?#\s]+)@([A-Za-z0-9.-]+)(?::(\d{1,5}))?\/([A-Za-z0-9_.-]+)(?:\?[^#\s]*)?$/;

let bad = 0;
for (const name of process.argv.slice(2)) {
  const value = process.env[name];
  if (!value) {
    console.error(`::error::${name} is empty`);
    bad++;
    continue;
  }
  const m = STRICT.exec(value);
  if (!m) {
    console.error(
      `::error::${name} is not a valid postgres URI. The password must not contain unencoded @ / ? # or spaces ` +
        `(percent-encode them, e.g. @ -> %40, or use a letters-and-digits password).`,
    );
    bad++;
    continue;
  }
  try {
    decodeURIComponent(m[2]);
  } catch {
    console.error(`::error::${name}: the password has a broken %-escape`);
    bad++;
  }
}
if (bad) process.exit(1);
