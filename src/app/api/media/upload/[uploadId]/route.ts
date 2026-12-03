import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { eq, sql } from "drizzle-orm";
import { getSessionUser } from "@/lib/auth/session";
import { withUser } from "@/lib/db/client";
import { withService } from "@/lib/db/service";
import { mediaUploads } from "@/lib/db/schema";
import { DriveError, sendChunk } from "@/lib/drive/client";
import { isPhotoType, sniffMatches, UPLOAD_CHUNK_BYTES } from "@/lib/media/limits";
import { errorMessage } from "@/lib/db/errors";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

/**
 * One chunk of a photo upload (started by startPhotoUploads). Chunks arrive in
 * order with an "x-chunk-start" header; each is forwarded to the Google Drive
 * session, which only the server knows. The first chunk must really be the
 * image type that was declared.
 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ uploadId: string }> }) {
  const { uploadId } = await params;
  if (!UUID_RE.test(uploadId)) return fail("Unknown upload.", 404);

  const user = await getSessionUser();
  if (!user) return fail("Please sign in.", 401);

  // Upload sessions are read and written with the service role (only the
  // server knows the Drive session URL), always for the signed-in uploader.
  let row: Pick<
    typeof mediaUploads.$inferSelect,
    "id" | "user_id" | "mime" | "expected_bytes" | "received_bytes" | "session_url" | "drive_file_id" | "created_at"
  > | undefined;
  try {
    // An approved member (public.is_approved(), as the member), as before.
    const approved = await withUser(user.id, async (tx) => {
      const res = await tx.execute(sql`select public.is_approved() as ok`);
      return (res.rows as { ok?: unknown }[])[0]?.ok === true;
    });
    if (!approved) return fail("Please sign in.", 401);
    [row] = await withService(user.id, (tx) =>
      tx
        .select({
          id: mediaUploads.id,
          user_id: mediaUploads.user_id,
          mime: mediaUploads.mime,
          expected_bytes: mediaUploads.expected_bytes,
          received_bytes: mediaUploads.received_bytes,
          session_url: mediaUploads.session_url,
          drive_file_id: mediaUploads.drive_file_id,
          created_at: mediaUploads.created_at,
        })
        .from(mediaUploads)
        .where(eq(mediaUploads.id, uploadId))
        .limit(1),
    );
  } catch (e) {
    console.error("[media] upload lookup failed:", errorMessage(e));
    return fail("Upload failed. Please try again.", 503);
  }
  if (!row || row.user_id !== user.id) return fail("Unknown upload.", 404);
  if (row.drive_file_id) return NextResponse.json({ done: true });
  if (Date.now() - new Date(row.created_at).getTime() > 6 * 60 * 60 * 1000) return fail("This upload expired. Please try again.", 410);

  const start = Number(request.headers.get("x-chunk-start"));
  if (!Number.isInteger(start) || start !== row.received_bytes) {
    return NextResponse.json({ error: "Out of order.", received: row.received_bytes }, { status: 409 });
  }
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > UPLOAD_CHUNK_BYTES) return fail("Chunk too large.", 413);

  const bytes = new Uint8Array(await request.arrayBuffer());
  const end = start + bytes.byteLength;
  const isLast = end === row.expected_bytes;
  if (bytes.byteLength === 0 || bytes.byteLength > UPLOAD_CHUNK_BYTES || end > row.expected_bytes || (!isLast && bytes.byteLength !== UPLOAD_CHUNK_BYTES)) {
    return fail("Bad chunk size.", 400);
  }
  if (start === 0 && (!isPhotoType(row.mime) || !sniffMatches(row.mime, bytes))) {
    return fail("That file isn't a photo we can use (JPEG, PNG, WebP or GIF).", 415);
  }

  try {
    const result = await sendChunk(row.session_url, bytes, start, row.expected_bytes);
    const id = row.id;
    if (result.done) {
      const expected = row.expected_bytes;
      await withService(user.id, (tx) =>
        tx.update(mediaUploads).set({ received_bytes: expected, drive_file_id: result.fileId }).where(eq(mediaUploads.id, id)),
      );
      return NextResponse.json({ done: true });
    }
    await withService(user.id, (tx) => tx.update(mediaUploads).set({ received_bytes: result.received }).where(eq(mediaUploads.id, id)));
    return NextResponse.json({ done: false, received: result.received });
  } catch (e) {
    const status = e instanceof DriveError ? e.status : 502;
    return fail(e instanceof DriveError ? e.message : "Upload failed. Please try again.", status);
  }
}
