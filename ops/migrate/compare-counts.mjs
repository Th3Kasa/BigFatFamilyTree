// Compares exact row counts of every table in the public and backup schemas
// between Supabase (SUPABASE_DB_URL) and the Neon target (MIGRATE_TARGET_URL),
// and checks every auth user became a Better Auth user. Prints table names and
// counts only. Exits 1 on any mismatch.
import pg from "pg";

const source = process.env.SUPABASE_DB_URL;
const target = process.env.MIGRATE_TARGET_URL;
if (!source || !target) {
  console.error("::error::SUPABASE_DB_URL and MIGRATE_TARGET_URL are required");
  process.exit(1);
}

const quote = (id) => `"${id.replaceAll('"', '""')}"`;

// Supabase signs its pooler with its own private CA, which Node does not trust.
// The source read is encrypted but not CA-verified: the same trust libpq gives
// pg_dump/psql in run.sh (sslmode=require). The Neon target is fully verified.
async function withClient(url, fn, { verifyCa = true } = {}) {
  const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: verifyCa } });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function tableCounts(client) {
  const { rows } = await client.query(
    "select schemaname, tablename from pg_tables where schemaname in ('public','backup') order by 1, 2",
  );
  const counts = new Map();
  for (const { schemaname, tablename } of rows) {
    const r = await client.query(`select count(*)::bigint as n from ${quote(schemaname)}.${quote(tablename)}`);
    counts.set(`${schemaname}.${tablename}`, Number(r.rows[0].n));
  }
  return counts;
}

const [src, srcUsers] = await withClient(source, async (c) => [
  await tableCounts(c),
  Number((await c.query("select count(*)::bigint as n from auth.users")).rows[0].n),
], { verifyCa: false });
const [dst, dstUsers, dstCredentials] = await withClient(target, async (c) => [
  await tableCounts(c),
  Number((await c.query('select count(*)::bigint as n from public."user"')).rows[0].n),
  Number(
    (await c.query("select count(*)::bigint as n from public.account where provider_id = 'credential' and password is not null")).rows[0].n,
  ),
]);

let bad = 0;
for (const [table, n] of src) {
  const m = dst.get(table);
  const ok = m === n;
  if (!ok) bad++;
  console.log(`${ok ? "ok " : "BAD"} ${table}: supabase=${n} neon=${m ?? "missing"}`);
}
const usersOk = srcUsers === dstUsers && dstCredentials === srcUsers;
if (!usersOk) bad++;
console.log(`${usersOk ? "ok " : "BAD"} users: supabase=${srcUsers} neon=${dstUsers} credentials=${dstCredentials}`);

if (bad) {
  console.error(`::error::${bad} check(s) differ`);
  process.exit(1);
}
console.log("All counts match.");
