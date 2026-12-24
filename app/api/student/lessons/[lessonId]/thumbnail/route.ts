import { NextResponse } from "next/server";
import { resolveYoutubeLessonAccess } from "@/lib/student-video-access";

export const dynamic = "force-dynamic";

/**
 * Cover thumbnail for the player, proxied through our own origin.
 * A direct i.ytimg.com URL would put the video id in the page source,
 * so the browser only ever sees /api/student/lessons/<lessonId>/thumbnail.
 * Same enrolment gate as the video endpoint.
 */
export async function GET(
  _request: Request,
  { params }: { params: { lessonId: string } },
) {
  const access = await resolveYoutubeLessonAccess(params.lessonId);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  for (const name of ["maxresdefault", "sddefault", "hqdefault"]) {
    try {
      const upstream = await fetch(
        `https://i.ytimg.com/vi/${access.videoId}/${name}.jpg`,
        { cache: "no-store" },
      );
      if (!upstream.ok || !upstream.body) continue;
      const contentType = upstream.headers.get("content-type") ?? "image/jpeg";
      if (!contentType.startsWith("image/")) continue;
      // YouTube serves a tiny 120x90 placeholder with 200 for missing sizes.
      const bytes = await upstream.arrayBuffer();
      if (bytes.byteLength < 2048 && name !== "hqdefault") continue;
      return new NextResponse(bytes, {
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "private, max-age=86400",
        },
      });
    } catch {
      // try the next size; the cover falls back to a plain backdrop
    }
  }
  return NextResponse.json({ error: "Thumbnail unavailable." }, { status: 404 });
}
