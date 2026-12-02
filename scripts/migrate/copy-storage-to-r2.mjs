// Copies every object in the Supabase Storage buckets to the private R2 bucket,
// keyed `<bucket>/<object name>` exactly as stored in the database (so no path
// in the database changes). Idempotent: an object already in R2 with the same
// size and sha256 is skipped. Verifies each upload. Prints counts only, never
// object names (they can contain family member ids) or credentials.
//
// CI: env comes from the db-migrate workflow.
// Local: node --env-file=.env.migration.local scripts/migrate/copy-storage-to-r2.mjs
import { createHash } from "node:crypto";
import { S3Client, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

const BUCKETS = ["photos", "audio"];
const PAGE = 1000;

function need(name) {
  const v = process.env[name];
  if (!v) {
    console.error(`::error::${name} is not set`);
    process.exit(1);
  }
  return v;
}

const supabaseUrl = need("SUPABASE_URL").replace(/\/+$/, "");
const serviceKey = need("SUPABASE_SERVICE_ROLE_KEY");
const bucket = need("R2_BUCKET");
const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${need("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: need("R2_ACCESS_KEY_ID"), secretAccessKey: need("R2_SECRET_ACCESS_KEY") },
});

const authHeaders = { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey };

async function supabase(path, init = {}) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${supabaseUrl}/storage/v1/${path}`, { ...init, headers: { ...authHeaders, ...init.headers } });
    if (res.ok) return res;
    if (attempt >= 4 || (res.status < 500 && res.status !== 429)) {
      throw new Error(`Supabase Storage ${init.method ?? "GET"} failed with HTTP ${res.status}`);
    }
    await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
  }
}

// Supabase's list endpoint returns one folder level; folders have id === null.
async function listAll(storageBucket, prefix = "") {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const res = await supabase(`object/list/${encodeURIComponent(storageBucket)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefix, limit: PAGE, offset, sortBy: { column: "name", order: "asc" } }),
    });
    const items = await res.json();
    for (const item of items) {
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.id === null) out.push(...(await listAll(storageBucket, path)));
      else out.push({ path, size: Number(item.metadata?.size ?? -1), contentType: item.metadata?.mimetype });
    }
    if (items.length < PAGE) return out;
  }
}

const encodePath = (p) => p.split("/").map(encodeURIComponent).join("/");

async function alreadyThere(key, size, sha256) {
  try {
    const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return head.ContentLength === size && head.Metadata?.sha256 === sha256;
  } catch (err) {
    if (err?.$metadata?.httpStatusCode === 404 || err?.name === "NotFound") return false;
    throw err;
  }
}

let copied = 0;
let skipped = 0;
let bytes = 0;
const failures = [];

for (const storageBucket of BUCKETS) {
  let objects;
  try {
    objects = await listAll(storageBucket);
  } catch (err) {
    console.error(`::error::listing bucket ${storageBucket} failed: ${err.message}`);
    process.exit(1);
  }
  console.log(`${storageBucket}: ${objects.length} object(s)`);
  for (const obj of objects) {
    const key = `${storageBucket}/${obj.path}`;
    try {
      const res = await supabase(`object/${encodeURIComponent(storageBucket)}/${encodePath(obj.path)}`);
      const body = Buffer.from(await res.arrayBuffer());
      if (obj.size >= 0 && body.length !== obj.size) throw new Error(`size mismatch (${body.length} vs ${obj.size})`);
      const sha256 = createHash("sha256").update(body).digest("hex");
      if (await alreadyThere(key, body.length, sha256)) {
        skipped++;
        continue;
      }
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: obj.contentType || res.headers.get("content-type") || "application/octet-stream",
          ContentLength: body.length,
          ChecksumSHA256: createHash("sha256").update(body).digest("base64"),
          Metadata: { sha256 },
        }),
      );
      if (!(await alreadyThere(key, body.length, sha256))) throw new Error("verification after upload failed");
      copied++;
      bytes += body.length;
    } catch (err) {
      failures.push(`${storageBucket} #${copied + skipped + failures.length + 1}: ${err.message}`);
    }
  }
}

console.log(`copied ${copied}, skipped (already identical) ${skipped}, failed ${failures.length}, ${(bytes / 1048576).toFixed(1)} MB uploaded`);
if (failures.length) {
  for (const f of failures.slice(0, 20)) console.error(f);
  process.exit(1);
}
