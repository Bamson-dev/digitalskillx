/**
 * Lesson notes: the admin "Text content" field (lessons.content_text)
 * shown to students below the player on every lesson type.
 * Text lessons already render content_text as their main body, so the
 * notes panel is for the other types (video, audio, embed, pdf, etc.)
 * to avoid showing the same text twice.
 */

export function hasLessonNotes(contentText: string | null | undefined): boolean {
  return Boolean(contentText && contentText.trim().length > 0);
}

export function shouldShowLessonNotesPanel(
  lessonType: string,
  contentText: string | null | undefined,
): boolean {
  if (lessonType === "text") return false;
  return hasLessonNotes(contentText);
}

export type LessonNotesSegment =
  | { type: "text"; value: string }
  | { type: "link"; value: string; href: string };

const LINK_PATTERN =
  /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

function trimTrailingPunctuation(value: string): { core: string; tail: string } {
  let core = value;
  let tail = "";
  while (core.length > 0 && /[.,;:!?)\]}]$/.test(core)) {
    tail = core.slice(-1) + tail;
    core = core.slice(0, -1);
  }
  return { core, tail };
}

/**
 * Split plain lesson-notes text into text and clickable link segments.
 * Line breaks and spacing stay inside the text segments untouched;
 * rendering uses whitespace-pre-wrap so they display exactly as entered.
 */
export function linkifyLessonNotes(text: string): LessonNotesSegment[] {
  const segments: LessonNotesSegment[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(LINK_PATTERN)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const { core, tail } = trimTrailingPunctuation(raw);
    if (!core) continue;
    if (start > lastIndex) {
      segments.push({ type: "text", value: text.slice(lastIndex, start) });
    }
    const href = core.includes("@") && !core.includes("://")
      ? `mailto:${core}`
      : core.startsWith("www.")
        ? `https://${core}`
        : core;
    segments.push({ type: "link", value: core, href });
    if (tail) segments.push({ type: "text", value: tail });
    lastIndex = start + raw.length;
  }
  if (lastIndex < text.length) {
    segments.push({ type: "text", value: text.slice(lastIndex) });
  }
  return segments;
}
