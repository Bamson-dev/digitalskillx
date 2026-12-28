/**
 * Lesson notes: the admin "Text content" field (lessons.content_text)
 * shown to students below the player on every lesson type.
 * Text lessons already render content_text as their main body, so the
 * notes panel is for the other types (video, audio, embed, pdf, etc.)
 * to avoid showing the same text twice.
 *
 * Raw Google Drive / Google Docs URLs pasted into lesson text or
 * notes (e.g. Done-For-You Sales Vault lessons 03/06/08/09/10) are
 * never shown as raw URL text: they render as a proper download
 * button labelled "Download: <file name or lesson-derived name>".
 * Every other URL stays a normal clickable link, exactly as before.
 * The stored lesson content is not changed; this is display only, so
 * no student loses access and the admin data fix can happen any time.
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
  | { type: "link"; value: string; href: string }
  | { type: "download"; value: string; href: string; label: string };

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

// ── Google Drive / Docs download buttons ────────────────────────────

const DRIVE_HOSTS = new Set(["drive.google.com", "docs.google.com"]);

export function isGoogleDriveUrl(raw: string): boolean {
  try {
    const url = new URL(raw.startsWith("www.") ? `https://${raw}` : raw);
    return DRIVE_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Turn a Drive/Docs sharing URL into a direct download URL where the
 * file id is known. Folders and unknown shapes keep the original URL
 * (still behind a download button, never shown raw).
 */
export function googleDriveDownloadHref(raw: string): string {
  const href = raw.startsWith("www.") ? `https://${raw}` : raw;
  try {
    const url = new URL(href);
    const host = url.hostname.toLowerCase();
    if (!DRIVE_HOSTS.has(host)) return href;
    const path = url.pathname;
    const fileMatch = path.match(/\/file\/d\/([A-Za-z0-9_-]+)/);
    if (fileMatch) {
      return `https://drive.google.com/uc?export=download&id=${fileMatch[1]}`;
    }
    const openId = url.searchParams.get("id");
    if (openId && (path === "/open" || path === "/uc")) {
      return `https://drive.google.com/uc?export=download&id=${openId}`;
    }
    const docMatch = path.match(/\/(document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]+)/);
    if (docMatch) {
      const format =
        docMatch[1] === "spreadsheets" ? "xlsx" : docMatch[1] === "presentation" ? "pptx" : "pdf";
      return `https://docs.google.com/${docMatch[1]}/d/${docMatch[2]}/export?format=${format}`;
    }
    return href;
  } catch {
    return href;
  }
}

const GENERIC_LABEL = /^(download( here| now| link| file)?|click here|here|link|get it|open|view)$/i;

/**
 * A usable file/lesson name for a download button, or null when the
 * candidate is empty, a raw URL, or generic filler ("click here").
 */
export function cleanDownloadName(candidate: string | null | undefined): string | null {
  if (!candidate) return null;
  const name = candidate
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–—:·•]+|[\s\-–—:·•]+$/g, "")
    .trim();
  if (name.length < 2 || name.length > 90) return null;
  if (/https?:\/\/|www\.|drive\.google|docs\.google/i.test(name)) return null;
  if (GENERIC_LABEL.test(name)) return null;
  return name.replace(/^download:\s*/i, "");
}

export function downloadButtonLabel(
  name: string | null | undefined,
  lessonTitle?: string | null,
): string {
  const resolved = cleanDownloadName(name) ?? cleanDownloadName(lessonTitle) ?? "Lesson file";
  return `Download: ${resolved}`;
}

/** Name hinted by the text right before a URL on the same line. */
function nameFromPrecedingText(textBefore: string): string | null {
  const line = textBefore.split(/\n/).pop() ?? "";
  // "Sales Page Template: <url>" / "Download the checklist - <url>"
  const cleaned = line.replace(/^\s*(download|get|open|link)\b[:\s-]*/i, "");
  return cleanDownloadName(cleaned);
}

/**
 * Split plain lesson-notes text into text, clickable link and Drive
 * download-button segments. Line breaks and spacing stay inside the
 * text segments untouched; rendering uses whitespace-pre-wrap.
 */
export function linkifyLessonNotes(
  text: string,
  opts: { lessonTitle?: string | null } = {},
): LessonNotesSegment[] {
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
    if (isGoogleDriveUrl(href)) {
      segments.push({
        type: "download",
        value: core,
        href: googleDriveDownloadHref(href),
        label: downloadButtonLabel(
          nameFromPrecedingText(text.slice(0, start)),
          opts.lessonTitle,
        ),
      });
    } else {
      segments.push({ type: "link", value: core, href });
    }
    if (tail) segments.push({ type: "text", value: tail });
    lastIndex = start + raw.length;
  }
  if (lastIndex < text.length) {
    segments.push({ type: "text", value: text.slice(lastIndex) });
  }
  return segments;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const DOWNLOAD_BUTTON_STYLE =
  "display:inline-flex;align-items:center;gap:8px;background:#C00000;color:#ffffff;" +
  "padding:10px 16px;border-radius:8px;font-weight:700;text-decoration:none;margin:4px 0";

function downloadButtonHtml(href: string, label: string): string {
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer" style="${DOWNLOAD_BUTTON_STYLE}">${escapeHtml(label)}</a>`;
}

/**
 * Text-lesson body (lessons.content_text rendered as HTML): replace
 * raw Drive/Docs URLs and Drive anchors with download buttons, keep
 * every other link and all other markup exactly as stored. Plain
 * text bodies keep their line breaks.
 */
export function renderLessonTextHtml(
  contentText: string,
  opts: { lessonTitle?: string | null } = {},
): string {
  let html = contentText;

  // 1) Existing anchors pointing at Drive/Docs become download buttons.
  //    A meaningful anchor text is kept as the file name.
  html = html.replace(
    /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi,
    (whole, doubleQuoted: string | undefined, singleQuoted: string | undefined, inner: string) => {
      const href = (doubleQuoted ?? singleQuoted ?? "").trim();
      if (!isGoogleDriveUrl(href)) return whole;
      return downloadButtonHtml(
        googleDriveDownloadHref(href),
        downloadButtonLabel(cleanDownloadName(inner), opts.lessonTitle),
      );
    },
  );

  // 2) Bare Drive/Docs URLs in text nodes (never inside a tag/attribute).
  html = html
    .split(/(<[^>]+>)/g)
    .map((chunk) => {
      if (chunk.startsWith("<")) return chunk;
      return chunk.replace(
        /https?:\/\/(?:drive|docs)\.google\.com\/[^\s<>"']+/gi,
        (raw: string, offset: number, whole: string) => {
          const { core, tail } = trimTrailingPunctuation(raw);
          return (
            downloadButtonHtml(
              googleDriveDownloadHref(core),
              downloadButtonLabel(
                nameFromPrecedingText(whole.slice(0, offset)),
                opts.lessonTitle,
              ),
            ) + tail
          );
        },
      );
    })
    .join("");

  // Plain-text body (no markup at all): preserve line breaks so the
  // button sits on its own line as the admin entered it.
  if (!/<[a-z][^>]*>/i.test(contentText) && html.includes("\n")) {
    html = html.replace(/\n/g, "<br />");
  }
  return html;
}
