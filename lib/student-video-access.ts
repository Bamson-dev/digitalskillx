import "server-only";
import { cookies } from "next/headers";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { syncStudentCourseAccess } from "@/lib/admin-student-onboarding";
import { readImpersonation } from "@/lib/impersonation";
import {
  COURSE_CONTINUITY_COOKIE,
  readContinuityPayload,
} from "@/lib/course-continuity/token";
import { computeLockedLessonIds } from "@/lib/lesson-locking";
import { getLessonWatchState, type LessonWatchState } from "@/lib/lesson-watch-progress";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { isYoutubeLesson, youtubeVideoIdForLesson } from "@/lib/youtube-player";
import { displayStudentLessonTitle } from "@/lib/lesson-display";

/**
 * Server-side gate for student lesson videos.
 *
 * The YouTube video id is only ever returned from here, to a signed-in
 * student who is enrolled in the lesson's course (or an admin previewing /
 * impersonating that student). It is never rendered into page HTML, and a
 * non-enrolled or signed-out request gets nothing. Locked, drip-scheduled
 * and coming-soon lessons are refused exactly as the lesson page refuses
 * them.
 */

export type RequestStudent = {
  studentId: string;
  email: string | null;
  isAdmin: boolean;
  /** True when an admin is viewing as this student. */
  impersonated: boolean;
};

/** Who is making this request, mirroring requireStudent()'s session rules. */
export async function resolveRequestStudent(): Promise<RequestStudent | null> {
  const session = createClient();
  const {
    data: { user },
  } = await session.auth.getUser();

  if (user) {
    // Log in as student: admin session + signed impersonation cookie.
    try {
      const imp = await readImpersonation();
      if (imp && user.id === imp.adminId) {
        const admin = await createAdminClientAsync(session);
        const { data: student } = await admin
          .from("profiles")
          .select("id, email")
          .eq("id", imp.studentId)
          .maybeSingle();
        if (student) {
          return {
            studentId: student.id,
            email: student.email ?? null,
            isAdmin: false,
            impersonated: true,
          };
        }
      }
    } catch {
      // fall through to the signed-in user
    }

    const { data: profile } = await session
      .from("profiles")
      .select("email, role, is_suspended")
      .eq("id", user.id)
      .maybeSingle();
    if (profile?.is_suspended) return null;
    return {
      studentId: user.id,
      email: profile?.email ?? user.email ?? null,
      isAdmin: profile?.role === "admin",
      impersonated: false,
    };
  }

  // Classroom continuity cookie (signed) when Auth is briefly unavailable,
  // the same fallback the lesson page itself renders under.
  try {
    const payload = await readContinuityPayload(
      cookies().get(COURSE_CONTINUITY_COOKIE)?.value,
    );
    if (payload) {
      return {
        studentId: payload.sub,
        email: payload.email,
        isAdmin: payload.role === "admin",
        impersonated: false,
      };
    }
  } catch {
    // no continuity session
  }
  return null;
}

export type YoutubeLessonAccess =
  | {
      ok: true;
      studentId: string;
      courseId: string;
      videoId: string;
      title: string;
      durationSeconds: number | null;
      watch: LessonWatchState;
      nextLesson: { id: string; title: string } | null;
      /** False for admin preview without enrolment: play, but save nothing. */
      canSaveProgress: boolean;
    }
  | { ok: false; status: 401 | 403 | 404; error: string };

export async function resolveYoutubeLessonAccess(
  lessonId: string,
): Promise<YoutubeLessonAccess> {
  const requester = await resolveRequestStudent();
  if (!requester) {
    return { ok: false, status: 401, error: "Sign in to watch this lesson." };
  }

  await bootstrapRuntimeSecrets();
  const admin = await createAdminClientAsync(createClient());

  const { data: lesson } = await admin
    .from("lessons")
    .select(
      "id, module_id, title, lesson_type, content_url, youtube_video_id, duration_seconds, is_locked, is_free_preview, is_coming_soon, drip_days, drip_date, position",
    )
    .eq("id", lessonId)
    .maybeSingle();
  if (!lesson || !isYoutubeLesson(lesson)) {
    return { ok: false, status: 404, error: "Lesson video not found." };
  }
  const videoId = youtubeVideoIdForLesson(lesson);
  if (!videoId) {
    return { ok: false, status: 404, error: "Lesson video not found." };
  }
  if (lesson.is_coming_soon) {
    return { ok: false, status: 403, error: "This lesson is not available yet." };
  }

  const { data: moduleRow } = await admin
    .from("modules")
    .select("course_id")
    .eq("id", lesson.module_id)
    .maybeSingle();
  const courseId = moduleRow?.course_id;
  if (!courseId) {
    return { ok: false, status: 404, error: "Lesson video not found." };
  }

  // Reconcile orphan enrolments exactly like the lesson page does, then
  // require a real enrolment row. Free-preview status alone is not enough:
  // the video id goes to enrolled students only.
  let studentId = requester.studentId;
  try {
    studentId = await syncStudentCourseAccess(admin, {
      authUserId: requester.studentId,
      profileEmail: requester.email,
    });
  } catch (err) {
    console.error("[student-video] access sync failed; using requester id", err);
  }

  const { data: enrollment } = await admin
    .from("enrollments")
    .select("id, enrolled_at")
    .eq("student_id", studentId)
    .eq("course_id", courseId)
    .maybeSingle();

  const enrolled = Boolean(enrollment);
  if (!enrolled && !requester.isAdmin) {
    return { ok: false, status: 403, error: "You are not enrolled in this course." };
  }

  // Ordered course lessons for lock checks and the next-lesson end screen.
  const { data: modules } = await admin
    .from("modules")
    .select(
      "id, position, lessons(id, title, position, is_locked, is_free_preview, is_coming_soon, drip_days, drip_date)",
    )
    .eq("course_id", courseId);
  const ordered = [...(modules ?? [])]
    .sort((a, b) => a.position - b.position)
    .flatMap((mod) =>
      [...((mod.lessons as Array<Record<string, unknown>> | null) ?? [])].sort(
        (a, b) => Number(a.position ?? 0) - Number(b.position ?? 0),
      ),
    ) as Array<{
    id: string;
    title: string;
    is_locked: boolean | null;
    is_free_preview: boolean | null;
    is_coming_soon: boolean | null;
    drip_days: number | null;
    drip_date: string | null;
  }>;

  const { data: progress } = await admin
    .from("lesson_progress")
    .select("lesson_id, completed")
    .eq("student_id", studentId);
  const completedIds = new Set<string>(
    (progress ?? []).filter((p) => p.completed).map((p) => p.lesson_id),
  );

  if (!requester.isAdmin) {
    const lockedIds = computeLockedLessonIds(
      ordered,
      completedIds,
      enrollment?.enrolled_at ?? null,
    );
    if (lockedIds.has(lesson.id)) {
      return { ok: false, status: 403, error: "This lesson is locked." };
    }
  }

  const currentIndex = ordered.findIndex((item) => item.id === lesson.id);
  const next =
    currentIndex >= 0 && currentIndex < ordered.length - 1
      ? ordered[currentIndex + 1]
      : null;

  const watch = enrolled
    ? await getLessonWatchState({
        studentId,
        lessonId: lesson.id,
        durationSeconds: lesson.duration_seconds,
      })
    : { completed: false, watchPercentage: 0, positionSeconds: 0 };

  return {
    ok: true,
    studentId,
    courseId,
    videoId,
    title: displayStudentLessonTitle(lesson.title),
    durationSeconds: lesson.duration_seconds ?? null,
    watch,
    nextLesson: next
      ? { id: next.id, title: displayStudentLessonTitle(next.title) }
      : null,
    canSaveProgress: enrolled,
  };
}
