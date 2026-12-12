/**
 * Telegram group visibility rules (pure, unit-tested).
 *
 * Link resolution: the course link always wins, then the platform fallback
 * link from Admin settings, then nothing renders. The Admin toggle hides
 * every banner, card, reminder, and email block when off.
 */

export const TELEGRAM_CARD_TITLE = "Join the student Telegram group";
export const TELEGRAM_CARD_LINE =
  "Ask questions, get help and hear about updates from other students and from me.";
export const TELEGRAM_BUTTON_LABEL = "Join on Telegram";
export const TELEGRAM_FIRST_LESSON_LINE =
  "Step 1: Join the Telegram group so you get help when you're stuck.";
export const TELEGRAM_REMINDER_LINE = "Have you joined the Telegram group yet?";
export const TELEGRAM_EMAIL_LINE =
  "Join the student Telegram group. Get help when you're stuck.";
export const TELEGRAM_REMINDER_KEY = "telegram_join_reminder";
export const TELEGRAM_CLICK_EVENT = "telegram_join_click";

export type TelegramSettings = {
  enabled: boolean;
  platformUrl: string | null;
};

export function resolveTelegramUrl(params: {
  courseUrl?: string | null;
  platformUrl?: string | null;
  enabled?: boolean;
}): string | null {
  if (params.enabled === false) return null;
  const course = params.courseUrl?.trim();
  if (course) return course;
  const platform = params.platformUrl?.trim();
  return platform || null;
}

export type TelegramCourseCandidate = {
  courseId: string;
  courseTitle?: string | null;
  telegramUrl?: string | null;
};

/**
 * Dashboard card: shown once, using the first enrolled course that has its
 * own link. Falls back to the platform link (attributed to the first
 * enrolled course for click counting) when no course link exists.
 */
export function pickDashboardTelegram(
  courses: TelegramCourseCandidate[],
  settings: TelegramSettings,
): { courseId: string; courseTitle: string | null; url: string } | null {
  if (!settings.enabled || courses.length === 0) return null;
  const withLink = courses.find((c) => c.telegramUrl?.trim());
  if (withLink) {
    return {
      courseId: withLink.courseId,
      courseTitle: withLink.courseTitle ?? null,
      url: withLink.telegramUrl!.trim(),
    };
  }
  const platform = settings.platformUrl?.trim();
  if (!platform) return null;
  return {
    courseId: courses[0].courseId,
    courseTitle: courses[0].courseTitle ?? null,
    url: platform,
  };
}

export function shouldShowTelegramReminder(params: {
  enabled: boolean;
  url: string | null;
  firstLessonCompleted: boolean;
  dismissed: boolean;
}): boolean {
  return Boolean(
    params.enabled && params.url && params.firstLessonCompleted && !params.dismissed,
  );
}

export type TelegramClickEventRow = {
  course_id: string | null;
  created_at: string;
};

export type TelegramClickTotal = {
  courseId: string | null;
  courseTitle: string;
  day: string;
  clicks: number;
};

/** Aggregate raw click events into per-course, per-day totals (Africa/Lagos days). */
export function aggregateTelegramClicks(
  events: TelegramClickEventRow[],
  titleByCourseId: Map<string, string>,
): TelegramClickTotal[] {
  const dayFormat = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const totals = new Map<string, TelegramClickTotal>();
  for (const event of events) {
    const day = dayFormat.format(new Date(event.created_at));
    const key = `${event.course_id ?? "none"}|${day}`;
    const existing = totals.get(key);
    if (existing) {
      existing.clicks += 1;
    } else {
      totals.set(key, {
        courseId: event.course_id,
        courseTitle: event.course_id
          ? (titleByCourseId.get(event.course_id) ?? "Course")
          : "Platform link",
        day,
        clicks: 1,
      });
    }
  }
  return [...totals.values()].sort(
    (a, b) => b.day.localeCompare(a.day) || b.clicks - a.clicks,
  );
}
