import { youtubeId } from "@/lib/video";

/**
 * Pure helpers for the WebinarJam-style student YouTube player.
 *
 * The video id itself is never rendered into student HTML: the page only
 * knows a lesson *is* a YouTube lesson, and the id is fetched from the
 * authenticated `/api/student/lessons/[lessonId]/video` endpoint after the
 * student presses play. Everything in this file is safe to run in the
 * browser and in offline unit tests.
 */

export const YOUTUBE_PLAYER_ORIGIN = "https://digitalskillx.com";
export const YOUTUBE_IFRAME_API_SRC = "https://www.youtube.com/iframe_api";
export const YOUTUBE_NOCOOKIE_HOST = "https://www.youtube-nocookie.com";

/** Playback speeds offered by the custom controls (spec: 0.75x–2x). */
export const PLAYER_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

/** A lesson counts as complete once this much of it has been watched. */
export const COMPLETE_AT_PCT = 90;

/** Show the end screen this many seconds before the video actually ends. */
export const END_SCREEN_LEAD_SECONDS = 0.5;

/** Seconds the "Next lesson" countdown runs before auto-advancing. */
export const NEXT_LESSON_COUNTDOWN_SECONDS = 5;

/** How often the resume position is saved while playing. */
export const RESUME_SAVE_INTERVAL_MS = 10_000;

/** How long custom controls stay visible after the last interaction. */
export const CONTROLS_HIDE_AFTER_MS = 3_000;

export type YoutubeLessonLike = {
  lesson_type?: string | null;
  content_url?: string | null;
  youtube_video_id?: string | null;
};

const YOUTUBE_ID_RE = /^[\w-]{11}$/;

/** The YouTube video id for a lesson row, from the id column or the URL. */
export function youtubeVideoIdForLesson(
  lesson: YoutubeLessonLike | null | undefined,
): string | null {
  if (!lesson) return null;
  const stored = lesson.youtube_video_id?.trim();
  if (stored && YOUTUBE_ID_RE.test(stored)) return stored;
  return youtubeId(lesson.content_url);
}

/**
 * True when a lesson should play through the custom YouTube player.
 * Covers every existing and future imported lesson: imports set
 * `youtube_video_id` (and usually a YouTube `content_url`), and manually
 * created video/embed lessons may only carry the URL.
 */
export function isYoutubeLesson(lesson: YoutubeLessonLike | null | undefined): boolean {
  if (!lesson) return false;
  const type = lesson.lesson_type ?? "video";
  if (type !== "video" && type !== "embed") return false;
  return youtubeVideoIdForLesson(lesson) !== null;
}

/**
 * Copy of a lesson row that is safe to send to the browser: YouTube ids and
 * YouTube content URLs are removed so they never appear in HTML/RSC source.
 * Non-YouTube content URLs are kept (file/pdf/audio lessons still need them).
 */
export function stripLessonVideoSecrets<T extends YoutubeLessonLike>(lesson: T): T {
  const youtube = isYoutubeLesson(lesson) || youtubeId(lesson.content_url) !== null;
  return {
    ...lesson,
    youtube_video_id: null,
    content_url: youtube ? null : lesson.content_url ?? null,
  };
}

/**
 * IFrame API playerVars for the student player. No YouTube chrome, no
 * related videos, no keyboard shortcuts inside the iframe (our wrapper owns
 * the keyboard), no annotations, inline playback on iOS, and no native
 * fullscreen button (the wrapper goes fullscreen instead).
 *
 * `origin` should be the hosting page origin — in production that is
 * https://digitalskillx.com.
 */
export function youtubePlayerVars(origin: string = YOUTUBE_PLAYER_ORIGIN) {
  return {
    controls: 0,
    rel: 0,
    disablekb: 1,
    iv_load_policy: 3,
    playsinline: 1,
    fs: 0,
    modestbranding: 1,
    enablejsapi: 1,
    origin,
  } as const;
}

export function clampSeconds(value: number, duration: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  if (Number.isFinite(duration) && duration > 0) return Math.min(value, duration);
  return value;
}

/** Target time for a ±delta seek, clamped inside the video. */
export function seekTarget(current: number, delta: number, duration: number): number {
  return clampSeconds((Number.isFinite(current) ? current : 0) + delta, duration);
}

/**
 * What a tap at `xRatio` (0 = left edge, 1 = right edge) means when it is
 * the second tap of a double-tap: left third rewinds, right third forwards,
 * the middle just toggles play/pause.
 */
export function doubleTapAction(xRatio: number): "back" | "forward" | "toggle" {
  if (!Number.isFinite(xRatio)) return "toggle";
  if (xRatio < 1 / 3) return "back";
  if (xRatio > 2 / 3) return "forward";
  return "toggle";
}

/** Whole-percent watched, 0–100. */
export function watchPercentage(positionSeconds: number, durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  if (!Number.isFinite(positionSeconds) || positionSeconds <= 0) return 0;
  return Math.min(100, Math.round((positionSeconds / durationSeconds) * 100));
}

export function isCompleteAt(positionSeconds: number, durationSeconds: number): boolean {
  return watchPercentage(positionSeconds, durationSeconds) >= COMPLETE_AT_PCT;
}

/** End screen appears half a second before the end (and on the ended event). */
export function shouldShowEndScreen(current: number, duration: number): boolean {
  if (!Number.isFinite(duration) || duration <= 0) return false;
  if (!Number.isFinite(current) || current <= 0) return false;
  return duration - current <= END_SCREEN_LEAD_SECONDS;
}

/**
 * Where playback should start. An explicit `?t=` bookmark seek wins.
 * Otherwise resume from the saved position — unless the student had
 * essentially finished, in which case start again from the beginning.
 */
export function resumeStartSeconds(params: {
  resumeSeconds?: number | null;
  durationSeconds?: number | null;
  explicitSeekSeconds?: number | null;
}): number {
  const explicit = params.explicitSeekSeconds ?? 0;
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
  const resume = params.resumeSeconds ?? 0;
  if (!Number.isFinite(resume) || resume < 5) return 0;
  const duration = params.durationSeconds ?? 0;
  if (Number.isFinite(duration) && duration > 0) {
    if (resume >= duration - END_SCREEN_LEAD_SECONDS) return 0;
    if (watchPercentage(resume, duration) >= 95) return 0;
  }
  return Math.floor(resume);
}

/** `m:ss` under an hour, `h:mm:ss` above it. */
export function formatPlayerTime(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** True for iPhone/iPod (no element fullscreen; we fill the screen instead). */
export function isIPhoneLike(userAgent: string, maxTouchPoints = 0): boolean {
  if (/iPhone|iPod/i.test(userAgent)) return true;
  // iPads in desktop mode report as Macintosh but do support fullscreen,
  // so they intentionally do not count here.
  void maxTouchPoints;
  return false;
}
