import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { canAccessObject } from "@/lib/storage/access";
import { PHOTO_BUCKET, photoStoragePath } from "@/lib/storage/photo-path";
import { getObject } from "@/lib/storage/r2";
import { PHOTO_SIZES, type PhotoSize } from "@/lib/storage/sign";
import { resizeForDisplay } from "@/lib/media/resize";
import { isPhotoType } from "@/lib/media/limits";
import { errorMessage } from "@/lib/db/errors";

const notFound = () => new NextResponse("Not found", { status: 404, headers: { "cache-control": "no-store" } });

/**
 * A profile photo from the private `photos` bucket, at avatar size.
 * /api/photo?p=<path in bucket>&w=<128|384|1024>
 *
 * The member's own access is checked first (the old storage policy
 * photos_approved_read, src/lib/storage/access.ts): signed-out visitors and
 * unapproved members get a 404. The file is then read from R2 by the server,
 * so no storage URL ever reaches the browser. The address
 * never changes for a given photo (uploads never overwrite a path), so the
 * browser keeps its own private copy for a week instead of re-downloading the
 * photo on every page, as it had to with hourly signed links.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const path = photoStoragePath(params.get("p"));
  const w = Number(params.get("w") ?? 384) as PhotoSize;
  if (!path || /^https?:/i.test(params.get("p") ?? "") || !PHOTO_SIZES.includes(w)) return notFound();

  const etag = `"${path}-${w}"`;
  const cache = "private, max-age=604800, immutable";
  if (request.headers.get("if-none-match") === etag) return new NextResponse(null, { status: 304, headers: { etag, "cache-control": cache } });

  const user = await getSessionUser();
  if (!user) return notFound();
  let file: Awaited<ReturnType<typeof getObject>>;
  try {
    if (!(await canAccessObject(user.id, PHOTO_BUCKET, "read", path))) return notFound();
    file = await getObject(PHOTO_BUCKET, path);
  } catch (e) {
    console.error("[photos] read failed:", errorMessage(e));
    return notFound();
  }
  if (!file) return notFound();

  const out = await resizeForDisplay(new Uint8Array(file.bytes), file.contentType || "image/jpeg", w);
  // When sharp is missing or fails, `out` is the stored object as is, with the
  // content type it was stored under. Only the four photo types are served
  // inline; anything else downloads as opaque bytes instead of rendering here.
  const type = out.type.split(";")[0].trim().toLowerCase();
  const inline = isPhotoType(type);
  return new NextResponse(out.body, {
    status: 200,
    headers: {
      "content-type": inline ? type : "application/octet-stream",
      ...(inline ? {} : { "content-disposition": "attachment" }),
      "content-length": String(out.body.byteLength),
      "cache-control": cache,
      etag,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
