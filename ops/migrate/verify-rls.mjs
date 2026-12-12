// Live check of the privilege model on a migrated Neon branch, as the runtime
// role (app_login) through the same transaction shape src/lib/db/client.ts uses.
// Prints pass/fail lines only: never a connection string, id or row content.
//
//   node --env-file=.env.neon.rehearsal.local ops/migrate/verify-rls.mjs
import pg from "pg";

const url = process.env.DATABASE_URL;
const serviceUrl = process.env.DATABASE_URL_SERVICE;
if (!url || !serviceUrl) {
  console.error("DATABASE_URL and DATABASE_URL_SERVICE are required");
  process.exit(1);
}

let failed = 0;
const check = (name, ok) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) failed++;
};

async function asUser(userId, fn) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query("begin");
    await c.query(
      "select set_config('request.user_id',$1,true), set_config('role',$2,true), set_config('statement_timeout','15s',true)",
      [userId, userId ? "authenticated" : "anon"],
    );
    return await fn(c);
  } finally {
    await c.query("rollback").catch(() => {});
    await c.end();
  }
}
const denied = async (c, sql) => {
  await c.query("savepoint s");
  try {
    await c.query(sql);
    return false;
  } catch (e) {
    await c.query("rollback to savepoint s");
    return e.code === "42501";
  }
};
const succeeds = async (c, sql) => {
  await c.query("savepoint s");
  try {
    await c.query(sql);
    await c.query("release savepoint s");
    return true;
  } catch (e) {
    await c.query("rollback to savepoint s");
    console.log(`     ${e.code}: ${e.message}`);
    return false;
  }
};

// Pick two real members who can see different things: one with a profile and
// the service role read of profiles.
const svc = new pg.Client({ connectionString: serviceUrl });
await svc.connect();
const members = (await svc.query("select id from public.profiles order by created_at limit 2")).rows.map((r) => r.id);
const totalPeople = Number((await svc.query("select count(*)::int n from public.people")).rows[0].n);
await svc.end();

check("service role sees all people", totalPeople > 0);

await asUser("", async (c) => {
  // Anon has no EXECUTE on the policy helpers (same as on Supabase), so a read
  // fails closed with 42501; seeing zero rows is the other acceptable outcome.
  const zeroOrDenied = async (sql) => {
    await c.query("savepoint a");
    try {
      return Number((await c.query(sql)).rows[0].n) === 0;
    } catch (e) {
      await c.query("rollback to savepoint a");
      return e.code === "42501";
    }
  };
  check("anon gets no people", await zeroOrDenied("select count(*)::int n from public.people"));
  check("anon gets no profiles", await zeroOrDenied("select count(*)::int n from public.profiles"));
});

await asUser(members[0], async (c) => {
  const n = Number((await c.query("select count(*)::int n from public.people")).rows[0].n);
  check("member A sees some people (RLS applies, not zero)", n > 0);
  check("auth.uid() is the member", (await c.query("select auth.uid()::text u")).rows[0].u === members[0]);
  check("member cannot read the Better Auth user table", await denied(c, 'select 1 from public."user" limit 1'));
  check("member cannot read sessions", await denied(c, "select 1 from public.session limit 1"));
  check("member cannot read accounts (password hashes)", await denied(c, "select 1 from public.account limit 1"));
  check("member cannot call create_member_profile", await denied(
    c,
    "select public.create_member_profile(gen_random_uuid(),'x@x.x','pin','x','x','x x','x',null,'x')",
  ));
  check("member cannot read the backup schema", await denied(c, "select 1 from backup.events_20261027 limit 1"));
  check("member cannot become service_role", await denied(c, "set local role service_role"));
  // Owner-only rights (db/bootstrap/post/05 section 4). Each statement runs in
  // a savepoint of a transaction that is always rolled back, so even a wrongly
  // granted TRUNCATE would undo itself.
  check("member cannot truncate people (TRUNCATE ignores RLS)", await denied(c, "truncate public.people"));
  check("member cannot add a trigger to people", await denied(
    c,
    "create trigger verify_rls_probe before update on public.people for each row execute function public.set_updated_at()",
  ));
  check("member cannot reindex people (MAINTAIN)", await denied(c, "reindex table public.people"));
  check("member cannot create a temporary table", await denied(c, "create temp table verify_rls_probe (x int)"));
  // A people write fires people_refresh_groups (statement level, even for zero
  // rows): REFRESH MATERIALIZED VIEW CONCURRENTLY needs TEMPORARY for the
  // view's owner, app_migrator (db/bootstrap/pre/01).
  check("member writes to people still refresh person_groups", await succeeds(
    c,
    "update public.people set notes_en = notes_en where false",
  ));
});

await asUser("", async (c) => {
  check("anon cannot truncate people", await denied(c, "truncate public.people"));
});

{
  // The privileged server role keeps row access but not owner-only rights.
  const s = new pg.Client({ connectionString: serviceUrl });
  await s.connect();
  try {
    await s.query("begin");
    check("service role cannot truncate audit_log", await denied(s, "truncate public.audit_log"));
  } finally {
    await s.query("rollback").catch(() => {});
    await s.end();
  }
}

if (members[1]) {
  const [a, b] = await Promise.all([
    asUser(members[0], async (c) => (await c.query("select id::text from public.people order by id")).rows.map((r) => r.id)),
    asUser(members[1], async (c) => (await c.query("select id::text from public.people order by id")).rows.map((r) => r.id)),
  ]);
  check("both members see data", a.length > 0 && b.length > 0);
  check("neither member sees more than exists", a.length <= totalPeople && b.length <= totalPeople);
}

console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll RLS checks passed.");
process.exit(failed ? 1 : 0);
