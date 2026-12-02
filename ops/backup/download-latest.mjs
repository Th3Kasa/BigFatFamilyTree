// Downloads the newest nightly dump from the R2 backup bucket and checks it
// against the sha256 stored with it.
//
//   node ops/backup/download-latest.mjs <out-file> [key]
//
// Without [key] it picks the newest object under nightly/. Env as upload.mjs.
// Prints the key, size and hash prefix only.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { S3Client, ListObjectsV2Command, GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";

const [out, explicitKey] = process.argv.slice(2);
const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BACKUP_BUCKET } = process.env;
if (!out || !R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BACKUP_BUCKET) {
  console.error("usage: download-latest.mjs <out-file> [key]  (R2_* and R2_BACKUP_BUCKET required)");
  process.exit(1);
}

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});

let key = explicitKey;
if (!key) {
  let token;
  let newest = null;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: R2_BACKUP_BUCKET, Prefix: "nightly/", ContinuationToken: token }),
    );
    for (const o of page.Contents ?? []) if (!newest || o.LastModified > newest.LastModified) newest = o;
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  if (!newest) {
    console.error("::error::no backups found under nightly/");
    process.exit(1);
  }
  key = newest.Key;
}

const head = await s3.send(new HeadObjectCommand({ Bucket: R2_BACKUP_BUCKET, Key: key }));
const expected = head.Metadata?.sha256;
const obj = await s3.send(new GetObjectCommand({ Bucket: R2_BACKUP_BUCKET, Key: key }));
const hash = createHash("sha256");
obj.Body.on("data", (d) => hash.update(d));
await pipeline(obj.Body, createWriteStream(out));
const actual = hash.digest("hex");
if (!expected || expected !== actual) {
  console.error("::error::downloaded backup does not match its stored sha256");
  process.exit(1);
}
console.log(`downloaded ${key}: ${head.ContentLength} bytes, sha256 ${actual.slice(0, 16)}… verified`);
