/**
 * Which lessons are locked for a student: sequential locking (previous
 * lesson must be complete) plus drip scheduling. Shared by the student
 * course page, the lesson page, and the authenticated video endpoint so
 * the player can never hand out a video the page would show as locked.
 */

export type LockableLesson = {
  id: string;
  is_free_preview?: boolean | null;
  is_coming_soon?: boolean | null;
  is_locked?: boolean | null;
  drip_days?: number | null;
  drip_date?: string | null;
};

export function computeLockedLessonIds(
  ordered: LockableLesson[],
  completedIds: Set<string>,
  enrolledAt: string | null,
  now: number = Date.now(),
): Set<string> {
  const locked = new Set<string>();
  for (let i = 0; i < ordered.length; i++) {
    const lesson = ordered[i];
    if (lesson.is_free_preview || lesson.is_coming_soon) continue;

    if (lesson.is_locked && i > 0) {
      let prevIdx = i - 1;
      while (prevIdx >= 0 && ordered[prevIdx].is_coming_soon) prevIdx--;
      if (prevIdx >= 0 && !completedIds.has(ordered[prevIdx].id)) {
        locked.add(lesson.id);
      }
    }

    if (lesson.drip_days && enrolledAt) {
      const unlockAt = new Date(enrolledAt).getTime() + lesson.drip_days * 86_400_000;
      if (now < unlockAt) locked.add(lesson.id);
    }
    if (lesson.drip_date && now < new Date(lesson.drip_date).getTime()) {
      locked.add(lesson.id);
    }
  }
  return locked;
}
