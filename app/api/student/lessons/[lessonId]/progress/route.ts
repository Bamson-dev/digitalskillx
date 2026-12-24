import { NextResponse } from "next/server";
import { resolveYoutubeLessonAccess } from "@/lib/student-video-access";
import { saveLessonWatchProgress } from "@/lib/lesson-watch-progress";

export const dynamic = "force-dynamic";

/**
 * Resume-position saves from the student player (every 10s while playing,
 * on pause, and on page hide). Marks the lesson complete at 90% watched.
 * Same enrolment gate as the video endpoint.
 */
export async function POST(
  request: Request,
  { params }: { params: { lessonId: string } },
) {
  const access = await resolveYoutubeLessonAccess(params.lessonId);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }
  if (!access.canSaveProgress) {
    // Admin preview without enrolment: play freely, record nothing.
    return NextResponse.json({ ok: true, saved: false });
  }

  let body: { positionSeconds?: unknown; durationSeconds?: unknown; ended?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid progress payload." }, { status: 400 });
  }
  const positionSeconds = Number(body.positionSeconds);
  const durationSeconds = Number(body.durationSeconds);
  if (!Number.isFinite(positionSeconds) || positionSeconds < 0) {
    return NextResponse.json({ error: "Invalid progress payload." }, { status: 400 });
  }

  try {
    const state = await saveLessonWatchProgress({
      studentId: access.studentId,
      lessonId: params.lessonId,
      positionSeconds,
      durationSeconds: Number.isFinite(durationSeconds)
        ? durationSeconds
        : access.durationSeconds ?? 0,
      ended: body.ended === true,
    });
    return NextResponse.json(
      {
        ok: true,
        saved: true,
        completed: state.completed,
        watchPercentage: state.watchPercentage,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    console.error("[student-video] progress save failed", err);
    return NextResponse.json({ error: "Could not save progress." }, { status: 500 });
  }
}
