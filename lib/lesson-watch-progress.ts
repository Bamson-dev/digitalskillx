import "server-only";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { recordLessonProgress } from "@/lib/progress";
import { isMissingColumnError } from "@/lib/schema-guard";
import { isCompleteAt, watchPercentage } from "@/lib/youtube-player";

/**
 * Resume position + completion for the student video player.
 *
 * Saves happen every 10s while playing, so they must be cheap and must
 * never undo earlier progress: `completed` only ever flips on, the stored
 * watch percentage only ever rises, and the completion side effects
 * (automations, certificate, milestone emails via recordLessonProgress)
 * fire exactly once, on the transition to complete at 90% watched.
 */

export type LessonWatchState = {
  completed: boolean;
  watchPercentage: number;
  positionSeconds: number;
};

const EMPTY: LessonWatchState = { completed: false, watchPercentage: 0, positionSeconds: 0 };

export async function getLessonWatchState(params: {
  studentId: string;
  lessonId: string;
  durationSeconds?: number | null;
}): Promise<LessonWatchState> {
  const admin = await createAdminClientAsync();
  const withPosition = await admin
    .from("lesson_progress")
    .select("completed, watch_percentage, position_seconds")
    .eq("student_id", params.studentId)
    .eq("lesson_id", params.lessonId)
    .maybeSingle();

  if (!withPosition.error) {
    const row = withPosition.data;
    if (!row) return EMPTY;
    return {
      completed: Boolean(row.completed),
      watchPercentage: row.watch_percentage ?? 0,
      positionSeconds: row.position_seconds ?? 0,
    };
  }

  if (!isMissingColumnError(withPosition.error.message)) {
    console.error("[lesson-watch] read failed", withPosition.error.message);
    return EMPTY;
  }

  // Migration 0073 not applied yet: estimate the resume point from the
  // stored percentage so cross-device resume still roughly works.
  const { data } = await admin
    .from("lesson_progress")
    .select("completed, watch_percentage")
    .eq("student_id", params.studentId)
    .eq("lesson_id", params.lessonId)
    .maybeSingle();
  if (!data) return EMPTY;
  const pct = data.watch_percentage ?? 0;
  const duration = params.durationSeconds ?? 0;
  return {
    completed: Boolean(data.completed),
    watchPercentage: pct,
    positionSeconds: duration > 0 ? Math.floor((pct / 100) * duration) : 0,
  };
}

export async function saveLessonWatchProgress(params: {
  studentId: string;
  lessonId: string;
  positionSeconds: number;
  durationSeconds: number;
  ended?: boolean;
}): Promise<LessonWatchState> {
  const duration = Math.max(0, Math.floor(params.durationSeconds || 0));
  const position = Math.max(
    0,
    Math.min(Math.floor(params.positionSeconds || 0), duration > 0 ? duration : Number.MAX_SAFE_INTEGER),
  );
  const pct = params.ended ? 100 : watchPercentage(position, duration);
  const reachedComplete = params.ended === true || isCompleteAt(position, duration);

  const existing = await getLessonWatchState({
    studentId: params.studentId,
    lessonId: params.lessonId,
    durationSeconds: duration,
  });
  const completed = existing.completed || reachedComplete;
  const next: LessonWatchState = {
    completed,
    watchPercentage: Math.max(existing.watchPercentage, pct),
    // Rewatching from the start moves the resume point back on purpose.
    positionSeconds: params.ended ? 0 : position,
  };

  const admin = await createAdminClientAsync();
  const base = {
    student_id: params.studentId,
    lesson_id: params.lessonId,
    watch_percentage: next.watchPercentage,
    completed,
    // Only stamp on the transition; omitting it afterwards preserves the
    // original completion time across the 10-second resume saves.
    ...(completed && !existing.completed
      ? { completed_at: new Date().toISOString() }
      : {}),
  };
  let { error } = await admin
    .from("lesson_progress")
    .upsert({ ...base, position_seconds: next.positionSeconds }, { onConflict: "student_id,lesson_id" });
  if (error && isMissingColumnError(error.message)) {
    ({ error } = await admin
      .from("lesson_progress")
      .upsert(base, { onConflict: "student_id,lesson_id" }));
  }
  if (error) {
    throw new Error(`Could not save lesson progress: ${error.message}`);
  }

  if (completed && !existing.completed) {
    // One-time completion side effects: automations, course completion,
    // certificate and milestone emails.
    await recordLessonProgress({
      studentId: params.studentId,
      lessonId: params.lessonId,
      watchPercentage: next.watchPercentage,
      completed: true,
    });
  }

  return next;
}
