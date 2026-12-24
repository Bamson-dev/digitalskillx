import { NextResponse } from "next/server";
import { resolveYoutubeLessonAccess } from "@/lib/student-video-access";

export const dynamic = "force-dynamic";

/**
 * The only place a student lesson's YouTube video id is handed out:
 * an authenticated request from a student enrolled in the course.
 * The id never appears in lesson page HTML.
 */
export async function GET(
  _request: Request,
  { params }: { params: { lessonId: string } },
) {
  const access = await resolveYoutubeLessonAccess(params.lessonId);
  if (!access.ok) {
    return NextResponse.json(
      { error: access.error },
      { status: access.status, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return NextResponse.json(
    {
      provider: "youtube",
      videoId: access.videoId,
      title: access.title,
      durationSeconds: access.durationSeconds,
      resumeSeconds: access.watch.positionSeconds,
      completed: access.watch.completed,
      nextLesson: access.nextLesson,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
