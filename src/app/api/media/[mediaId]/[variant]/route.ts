import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getSessionUser } from "@/lib/auth/session";
import { withUser } from "@/lib/db/client";
import { postMedia } from "@/lib/db/schema";
import { downloadFile, DriveError } from "@/lib/drive/client";
import { resizeForDisplay } from "@/lib/media/resize";
import { errorMessage } from "@/lib/db/errors";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A timeline photo, fetched from Google Drive for an approved member.
 * variant "thumb" is a ~720px copy for photo grids (made from the timeline
 * copy), "display" is the timeline copy; "original" the full-quality file
 * (add ?download=1 to save it). The row is read as the signed-in member
 * (withUser), so RLS decides access: signed-out visitors, unapproved members
 * and deleted posts get a 404. The browser keeps its own private copy for a week.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ mediaId: string; variant: string }> }) {
  const { mediaId, variant } = await params;
  if (!UUID_RE.test(mediaId) || (variant !== "thumb" && variant !== "display" && variant !== "original")) {
    return new NextResponse("Not found", { status: 404 });
  }

  const user = await getSessionUser();
  if (!user) return new NextResponse("Not found", { status: 404 });
  let media: { id: string; drive_original_id: string; drive_display_id: string; mime: string } | undefined;
  try {
    [media] = await withUser(user.id, (tx) =>
      tx
        .select({
          id: postMedia.id,
          drive_original_id: postMedia.drive_original_id,
          drive_display_id: postMedia.drive_display_id,
          mime: postMedia.mime,
        })
        .from(postMedia)
        .where(eq(postMedia.id, mediaId))
        .limit(1),
    );
  } catch (e) {
    console.error("[media] lookup failed:", errorMessage(e));
  }
  if (!media) return new NextResponse("Not found", { status: 404 });

  const etag = `"${media.id}-${variant}"`;
  if (request.headers.get("if-none-match") === etag) {
    return new NextResponse(null, { status: 304, headers: { etag, "cache-control": "private, max-age=604800, immutable" } });
  }

  try {
    const file = await downloadFile(variant === "original" ? media.drive_original_id : media.drive_display_id);
    if (variant === "thumb") {
      const small = await resizeForDisplay(new Uint8Array(await file.arrayBuffer()), "image/jpeg", 720);
      return new NextResponse(small.body, {
        status: 200,
        headers: {
          "content-type": small.type,
          "content-length": String(small.body.byteLength),
          "cache-control": "private, max-age=604800, immutable",
          etag,
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
        },
      });
    }
    const type = variant === "display" ? "image/jpeg" : media.mime;
    const ext = type.split("/")[1].replace("jpeg", "jpg");
    const headers = new Headers({
      "content-type": type,
      "cache-control": "private, max-age=604800, immutable",
      etag,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-disposition": `${request.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename="family-photo-${media.id.slice(0, 8)}.${ext}"`,
    });
    const length = file.headers.get("content-length");
    if (length) headers.set("content-length", length);
    return new NextResponse(file.body, { status: 200, headers });
  } catch (e) {
    const status = e instanceof DriveError && e.status === 404 ? 404 : 502;
    return new NextResponse(status === 404 ? "Not found" : "Photo temporarily unavailable", { status, headers: { "cache-control": "no-store" } });
  }
}
