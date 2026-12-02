// Uploads one pg_dump file to the locked R2 backup bucket and proves it arrived.
//
//   node ops/backup/upload.mjs <file> <object-key>
//
// Env: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BACKUP_BUCKET.
// The bucket has a 30-day object lock, so a key can never be overwritten or
// deleted early: keys carry a UTC timestamp and are written once. Prints sizes
// and hashes only.
import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { S3Client, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";

const [file, key] = process.argv.slice(2);
const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BACKUP_BUCKET } = process.env;
if (!file || !key || !R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BACKUP_BUCKET) {
  console.error("usage: upload.mjs <file> <key>  (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BACKUP_BUCKET required)");
  process.exit(1);
}
if (!/^[A-Za-z0-9/_.-]+$/.test(key) || key.includes("..")) {
  console.error("::error::object key has unexpected characters");
  process.exit(1);
}

const size = statSync(file).size;
if (size < 10_000) {
  console.error(`::error::dump is only ${size} bytes; refusing to upload an empty-looking backup`);
  process.exit(1);
}

const sha256 = await new Promise((resolve, reject) => {
  const h = createHash("sha256");
  createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
});

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});

await s3.send(
  new PutObjectCommand({
    Bucket: R2_BACKUP_BUCKET,
    Key: key,
    Body: createReadStream(file),
    ContentLength: size,
    ContentType: "application/octet-stream",
    Metadata: { sha256 },
  }),
);

const head = await s3.send(new HeadObjectCommand({ Bucket: R2_BACKUP_BUCKET, Key: key }));
if (head.ContentLength !== size || head.Metadata?.sha256 !== sha256) {
  console.error("::error::uploaded object does not match the local file");
  process.exit(1);
}
console.log(`uploaded ${key}: ${size} bytes, sha256 ${sha256.slice(0, 16)}…`);
