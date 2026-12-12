import "server-only";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { getPlatformSettingsAdmin } from "@/lib/platform-settings";
import { isMissingColumnError, isMissingRelationError } from "@/lib/schema-guard";
import {
  aggregateTelegramClicks,
  pickDashboardTelegram,
  resolveTelegramUrl,
  TELEGRAM_CLICK_EVENT,
  TELEGRAM_REMINDER_KEY,
  type TelegramClickTotal,
  type TelegramSettings,
} from "@/lib/telegram-visibility";

export async function getTelegramSettings(): Promise<TelegramSettings> {
  const settings = await getPlatformSettingsAdmin();
  return {
    enabled: settings.telegram_banners_enabled !== false,
    platformUrl: settings.telegram_group_url?.trim() || null,
  };
}

/** Course link wins, platform link is the fallback, toggle off hides all. */
export async function resolveCourseTelegramUrl(
  courseTelegramUrl: string | null | undefined,
): Promise<string | null> {
  const settings = await getTelegramSettings();
  return resolveTelegramUrl({
    courseUrl: courseTelegramUrl,
    platformUrl: settings.platformUrl,
    enabled: settings.enabled,
  });
}

/**
 * Dashboard card data: one card for the whole student, using the first
 * enrolled course that has its own Telegram link.
 */
export async function getDashboardTelegram(courseIds: string[]) {
  if (courseIds.length === 0) return null;
  const settings = await getTelegramSettings();
  if (!settings.enabled) return null;
  try {
    const admin = await createAdminClientAsync();
    const { data: courses } = await admin
      .from("courses")
      .select("id, title, community_telegram_url")
      .in("id", courseIds);
    const byId = new Map<string, { id: string; title: string; community_telegram_url: string | null }>(
      (courses ?? []).map((c) => [c.id, c]),
    );
    // Preserve enrolment order so the pick is stable.
    const candidates = courseIds
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((c) => ({
        courseId: c!.id,
        courseTitle: c!.title,
        telegramUrl: c!.community_telegram_url,
      }));
    return pickDashboardTelegram(candidates, settings);
  } catch (err) {
    console.error("[telegram] dashboard lookup failed", err);
    return null;
  }
}

/** Telegram link for an email about one course (bundle uses the main course). */
export async function getEmailTelegramUrl(courseId: string | null | undefined) {
  const settings = await getTelegramSettings();
  if (!settings.enabled) return null;
  let courseUrl: string | null = null;
  if (courseId) {
    try {
      const admin = await createAdminClientAsync();
      const { data } = await admin
        .from("courses")
        .select("community_telegram_url")
        .eq("id", courseId)
        .maybeSingle();
      courseUrl = data?.community_telegram_url ?? null;
    } catch {
      courseUrl = null;
    }
  }
  return resolveTelegramUrl({
    courseUrl,
    platformUrl: settings.platformUrl,
    enabled: settings.enabled,
  });
}

/** First enrolled course link for the welcome email, platform fallback after. */
export async function getStudentEmailTelegramUrl(
  studentId: string,
  extraCourseId?: string | null,
) {
  const settings = await getTelegramSettings();
  if (!settings.enabled) return null;
  try {
    const admin = await createAdminClientAsync();
    const { data: enrollments } = await admin
      .from("enrollments")
      .select("course_id")
      .eq("student_id", studentId);
    const ids: string[] = [
      ...new Set(
        ((enrollments ?? []) as { course_id: string }[]).map((r) => r.course_id),
      ),
    ];
    if (extraCourseId && !ids.includes(extraCourseId)) ids.unshift(extraCourseId);
    if (ids.length > 0) {
      const { data: courses } = await admin
        .from("courses")
        .select("id, title, community_telegram_url")
        .in("id", ids);
      const byId = new Map<string, { id: string; title: string; community_telegram_url: string | null }>(
      (courses ?? []).map((c) => [c.id, c]),
    );
      const candidates = ids
        .map((id) => byId.get(id))
        .filter(Boolean)
        .map((c) => ({
          courseId: c!.id,
          courseTitle: c!.title,
          telegramUrl: c!.community_telegram_url,
        }));
      const picked = pickDashboardTelegram(candidates, settings);
      if (picked) return picked.url;
    }
  } catch (err) {
    console.error("[telegram] welcome email lookup failed", err);
  }
  return resolveTelegramUrl({
    platformUrl: settings.platformUrl,
    enabled: settings.enabled,
  });
}

export async function isTelegramReminderDismissed(studentId: string) {
  try {
    const admin = await createAdminClientAsync();
    const { data, error } = await admin
      .from("student_prompt_dismissals")
      .select("key")
      .eq("student_id", studentId)
      .eq("key", TELEGRAM_REMINDER_KEY)
      .maybeSingle();
    if (error) {
      // Before migration 0066 lands, keep the reminder hidden rather than
      // showing it on every visit with no way to dismiss it.
      if (isMissingRelationError(error.message) || isMissingColumnError(error.message)) {
        return true;
      }
      return false;
    }
    return Boolean(data);
  } catch {
    return true;
  }
}

export async function dismissTelegramReminder(studentId: string) {
  const admin = await createAdminClientAsync();
  const { error } = await admin.from("student_prompt_dismissals").upsert(
    {
      student_id: studentId,
      key: TELEGRAM_REMINDER_KEY,
      dismissed_at: new Date().toISOString(),
    },
    { onConflict: "student_id,key" },
  );
  if (error) throw new Error(error.message);
}

/** Admin totals: join-button taps per course per day, last 30 days. */
export async function getTelegramClickTotals(): Promise<TelegramClickTotal[]> {
  try {
    const admin = await createAdminClientAsync();
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const [{ data: events }, { data: courses }] = await Promise.all([
      admin
        .from("product_events")
        .select("course_id, created_at")
        .eq("event_name", TELEGRAM_CLICK_EVENT)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(5000),
      admin.from("courses").select("id, title"),
    ]);
    const titles = new Map<string, string>((courses ?? []).map((c) => [c.id, c.title]));
    return aggregateTelegramClicks(events ?? [], titles);
  } catch (err) {
    console.error("[telegram] click totals failed", err);
    return [];
  }
}
