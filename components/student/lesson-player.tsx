"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Maximize,
  PictureInPicture,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { resolveVideo } from "@/lib/video";
import { YoutubeLessonPlayer } from "@/components/student/youtube-lesson-player";
import { displayStudentLessonTitle } from "@/lib/lesson-display";
import {
  linkifyLessonNotes,
  renderLessonTextHtml,
  shouldShowLessonNotesPanel,
} from "@/lib/lesson-notes";
import { cn } from "@/lib/utils";
import type { Lesson, Bookmark as BookmarkType } from "@/types/database";
import { MarkLessonCompleteButton } from "@/components/student/mark-lesson-complete-button";
import {
  saveLessonNote,
  addBookmark,
  deleteBookmark,
  updateWatchProgress,
} from "@/app/(student)/lessons/actions";

function parseSeekSeconds(raw: string | null): number {
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

export function LessonPlayer({
  lesson,
  studentEmail,
  completed,
  note,
  bookmarks,
  lessonIndex,
  totalLessons,
  prevLessonId,
  nextLessonId,
  nextLessonTitle,
  isYoutubeLesson = false,
}: {
  lesson: Lesson;
  studentEmail: string;
  completed: boolean;
  note: string;
  bookmarks: BookmarkType[];
  lessonIndex: number;
  totalLessons: number;
  prevLessonId?: string | null;
  nextLessonId?: string | null;
  nextLessonTitle?: string | null;
  /** True when this lesson plays through the custom YouTube player. The
   *  lesson row itself arrives with the video id already stripped out. */
  isYoutubeLesson?: boolean;
}) {
  const lessonTitle = displayStudentLessonTitle(lesson.title);

  return (
    <div className="space-y-0">
      <LessonContent
        lesson={lesson}
        studentEmail={studentEmail}
        isYoutubeLesson={isYoutubeLesson}
        nextLessonId={nextLessonId}
        nextLessonTitle={nextLessonTitle}
      />

      {shouldShowLessonNotesPanel(lesson.lesson_type, lesson.content_text) ? (
        <div className="px-4 pt-5 sm:px-0 sm:pt-6">
          <LessonNotesPanel contentText={lesson.content_text ?? ""} lessonTitle={lessonTitle} />
        </div>
      ) : null}

      <div className="space-y-5 px-4 pt-5 sm:px-0 sm:pt-6">
        <header className="space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-neutral-500">
            Lesson {lessonIndex} of {totalLessons}
          </p>
          <h1 className="font-display text-xl font-bold leading-tight tracking-tight text-neutral-950 sm:text-2xl lg:text-3xl">
            {lessonTitle}
          </h1>
          {lesson.description ? (
            <p className="max-w-2xl whitespace-pre-wrap break-words text-sm leading-relaxed text-neutral-600">
              <LessonTextSegments text={lesson.description} lessonTitle={lessonTitle} />
            </p>
          ) : null}
        </header>

        {/* Desktop / tablet actions */}
        <div className="hidden flex-wrap items-center gap-3 sm:flex">
          {completed ? (
            <span className="inline-flex h-11 items-center gap-2 bg-green-50 px-4 text-sm font-semibold text-green-800">
              <CheckCircle2 className="h-4 w-4" />
              Completed
            </span>
          ) : (
            <MarkLessonCompleteButton lessonId={lesson.id} />
          )}
          {nextLessonId ? (
            <Link
              href={`/lessons/${nextLessonId}`}
              className={cn(
                "inline-flex h-11 items-center gap-2 px-5 text-sm font-semibold",
                completed
                  ? "bg-brand text-white hover:bg-brand-700"
                  : "border border-neutral-200 text-neutral-800 hover:border-neutral-400",
              )}
            >
              Next lesson
              <ChevronRight className="h-4 w-4" />
            </Link>
          ) : null}
          {prevLessonId ? (
            <Link
              href={`/lessons/${prevLessonId}`}
              className="inline-flex h-11 items-center gap-1.5 px-2 text-sm font-medium text-neutral-500 hover:text-neutral-900"
            >
              <ChevronLeft className="h-4 w-4" />
              Previous
            </Link>
          ) : null}
        </div>

        <div className="space-y-3 border-t border-neutral-200 pt-2">
          <NotesPanel lessonId={lesson.id} note={note} />
          {lesson.lesson_type === "video" ? (
            <BookmarksPanel lessonId={lesson.id} bookmarks={bookmarks} />
          ) : null}
        </div>
      </div>

      {/* Mobile sticky study bar */}
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-neutral-200 bg-white p-3 sm:hidden">
        <div className="mx-auto flex max-w-lg items-center gap-2">
          {prevLessonId ? (
            <Link
              href={`/lessons/${prevLessonId}`}
              className="inline-flex h-12 w-12 shrink-0 items-center justify-center border border-neutral-200 text-neutral-700"
              aria-label="Previous lesson"
            >
              <ChevronLeft className="h-5 w-5" />
            </Link>
          ) : (
            <div className="h-12 w-12 shrink-0" aria-hidden />
          )}

          {completed ? (
            nextLessonId ? (
              <Link
                href={`/lessons/${nextLessonId}`}
                className="inline-flex h-12 min-h-[48px] flex-1 items-center justify-center gap-2 bg-brand text-sm font-bold text-white"
              >
                Next lesson
                <ChevronRight className="h-4 w-4" />
              </Link>
            ) : (
              <span className="inline-flex h-12 flex-1 items-center justify-center gap-2 bg-green-50 text-sm font-semibold text-green-800">
                <CheckCircle2 className="h-4 w-4" />
                Course progress saved
              </span>
            )
          ) : (
            <div className="flex-1">
              <MarkLessonCompleteButton lessonId={lesson.id} variant="mobile" />
            </div>
          )}

          {nextLessonId && !completed ? (
            <Link
              href={`/lessons/${nextLessonId}`}
              className="inline-flex h-12 w-12 shrink-0 items-center justify-center border border-neutral-200 text-neutral-700"
              aria-label="Next lesson"
            >
              <ChevronRight className="h-5 w-5" />
            </Link>
          ) : nextLessonId && completed ? (
            <div className="w-0" aria-hidden />
          ) : (
            <div className="h-12 w-12 shrink-0" aria-hidden />
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Lesson text with clickable links. Raw Google Drive/Docs URLs render
 * as download buttons, never as raw URL text; other URLs stay links.
 */
function LessonTextSegments({
  text,
  lessonTitle,
}: {
  text: string;
  lessonTitle?: string | null;
}) {
  return (
    <>
      {linkifyLessonNotes(text, { lessonTitle }).map((segment, i) =>
        segment.type === "download" ? (
          <a
            key={i}
            href={segment.href}
            target="_blank"
            rel="noreferrer"
            className="my-1 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#C00000] px-4 py-2.5 font-bold text-white no-underline hover:bg-[#a30000]"
          >
            <Download className="h-4 w-4 shrink-0" />
            {segment.label}
          </a>
        ) : segment.type === "link" ? (
          <a
            key={i}
            href={segment.href}
            target={segment.href.startsWith("mailto:") ? undefined : "_blank"}
            rel="noreferrer"
            className="font-medium text-brand underline underline-offset-2 hover:opacity-80"
          >
            {segment.value}
          </a>
        ) : (
          <span key={i}>{segment.value}</span>
        ),
      )}
    </>
  );
}

function LessonNotesPanel({
  contentText,
  lessonTitle,
}: {
  contentText: string;
  lessonTitle?: string | null;
}) {
  return (
    <section
      aria-label="Lesson notes"
      className="border border-neutral-200 bg-white px-4 py-4 dark:border-neutral-800 dark:bg-neutral-900 sm:px-5"
    >
      <h2 className="font-display text-sm font-bold text-neutral-900 dark:text-neutral-50">
        Lesson notes
      </h2>
      <div className="mt-2 select-text whitespace-pre-wrap break-words text-sm leading-relaxed text-neutral-700 dark:text-neutral-200">
        <LessonTextSegments text={contentText} lessonTitle={lessonTitle} />
      </div>
    </section>
  );
}

function LessonContent({
  lesson,
  studentEmail,
  isYoutubeLesson,
  nextLessonId,
  nextLessonTitle,
}: {
  lesson: Lesson;
  studentEmail: string;
  isYoutubeLesson: boolean;
  nextLessonId?: string | null;
  nextLessonTitle?: string | null;
}) {
  const lessonTitle = displayStudentLessonTitle(lesson.title);
  switch (lesson.lesson_type) {
    case "video":
      return (
        <Suspense
          fallback={
            <div className="aspect-video border-y border-neutral-200 bg-neutral-950 sm:border" />
          }
        >
          <VideoContent
            url={lesson.content_url}
            requiredPct={lesson.required_watch_pct}
            lessonId={lesson.id}
            lessonTitle={lessonTitle}
            durationSeconds={lesson.duration_seconds}
            studentEmail={studentEmail}
            isYoutubeLesson={isYoutubeLesson}
            nextLessonId={nextLessonId}
            nextLessonTitle={nextLessonTitle}
          />
        </Suspense>
      );
    case "pdf":
      return (
        <div className="overflow-hidden border-y border-neutral-200 bg-white sm:border">
          {lesson.content_url ? (
            <>
              <iframe src={lesson.content_url} className="h-[70vh] w-full" title={lessonTitle} />
              <div className="border-t border-neutral-200 px-4 py-3">
                <a
                  href={lesson.content_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 text-sm font-semibold text-brand"
                >
                  <Download className="h-4 w-4" /> Download PDF
                </a>
              </div>
            </>
          ) : (
            <p className="p-6 text-sm text-neutral-500">No PDF attached.</p>
          )}
        </div>
      );
    case "audio":
      return (
        <div className="border-y border-neutral-200 bg-white px-4 py-6 sm:border sm:px-5">
          {lesson.content_url ? (
            <audio controls className="w-full" src={lesson.content_url} />
          ) : (
            <p className="text-sm text-neutral-500">No audio attached.</p>
          )}
        </div>
      );
    case "text":
      return (
        <article
          className="prose prose-neutral max-w-none border-y border-neutral-200 bg-white px-4 py-6 prose-p:text-neutral-700 sm:border sm:px-6"
          dangerouslySetInnerHTML={{
            __html: renderLessonTextHtml(lesson.content_text ?? "<p>No content yet.</p>", {
              lessonTitle,
            }),
          }}
        />
      );
    case "slides":
    case "embed":
      if (isYoutubeLesson) {
        return (
          <Suspense
            fallback={
              <div className="aspect-video border-y border-neutral-200 bg-neutral-950 sm:border" />
            }
          >
            <VideoContent
              url={null}
              requiredPct={lesson.required_watch_pct}
              lessonId={lesson.id}
              lessonTitle={lessonTitle}
              durationSeconds={lesson.duration_seconds}
              studentEmail={studentEmail}
              isYoutubeLesson
              nextLessonId={nextLessonId}
              nextLessonTitle={nextLessonTitle}
            />
          </Suspense>
        );
      }
      return (
        <div className="overflow-hidden border-y border-neutral-200 bg-black sm:border">
          {lesson.content_url ? (
            <iframe
              src={lesson.content_url}
              className="h-[70vh] w-full"
              title={lessonTitle}
              allowFullScreen
            />
          ) : (
            <p className="bg-white p-6 text-sm text-neutral-500">No embed URL set.</p>
          )}
        </div>
      );
    case "download":
      return (
        <div className="flex items-center justify-between gap-4 border-y border-neutral-200 bg-white px-4 py-5 sm:border sm:px-5">
          <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
            <FileText className="h-5 w-5 shrink-0 text-brand" />
            <span className="truncate">{lessonTitle}</span>
          </span>
          {lesson.content_url ? (
            <a
              href={lesson.content_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-2 bg-brand px-4 py-2.5 text-sm font-semibold text-white"
            >
              <Download className="h-4 w-4" /> Download
            </a>
          ) : (
            <span className="text-sm text-neutral-500">No file</span>
          )}
        </div>
      );
    default:
      return null;
  }
}

function VideoContent({
  url,
  requiredPct,
  lessonId,
  lessonTitle,
  durationSeconds,
  studentEmail,
  isYoutubeLesson,
  nextLessonId,
  nextLessonTitle,
}: {
  url: string | null;
  requiredPct: number;
  lessonId: string;
  lessonTitle: string;
  durationSeconds: number | null;
  studentEmail: string;
  isYoutubeLesson: boolean;
  nextLessonId?: string | null;
  nextLessonTitle?: string | null;
}) {
  const video = resolveVideo(url);
  const fileRef = useRef<HTMLVideoElement>(null);
  const reported = useRef(false);
  const searchParams = useSearchParams();
  const seekSeconds = parseSeekSeconds(searchParams.get("t"));
  const autoplay = searchParams.get("autoplay") === "1";

  useEffect(() => {
    const el = fileRef.current;
    if (!el) return;
    const onTime = () => {
      if (!el.duration) return;
      const pct = Math.round((el.currentTime / el.duration) * 100);
      if (!reported.current && requiredPct > 0 && pct >= requiredPct) {
        reported.current = true;
        void updateWatchProgress(lessonId, pct, requiredPct);
      }
    };
    el.addEventListener("timeupdate", onTime);
    return () => el.removeEventListener("timeupdate", onTime);
  }, [lessonId, requiredPct]);

  useEffect(() => {
    const el = fileRef.current;
    if (!el || seekSeconds <= 0) return;
    const seek = () => {
      try {
        el.currentTime = seekSeconds;
      } catch {
        /* ignore seek errors before metadata */
      }
    };
    if (el.readyState >= 1) seek();
    else el.addEventListener("loadedmetadata", seek, { once: true });
  }, [seekSeconds, url]);

  // Every YouTube lesson plays through the custom player, even if a caller
  // forgot the flag: the id is then still only fetched from the server.
  if (isYoutubeLesson || video?.provider === "youtube") {
    return (
      <div className="relative overflow-hidden bg-black sm:border sm:border-neutral-200">
        <YoutubeLessonPlayer
          lessonId={lessonId}
          title={lessonTitle}
          studentEmail={studentEmail}
          durationSeconds={durationSeconds}
          nextLessonId={nextLessonId}
          nextLessonTitle={nextLessonTitle}
          seekSeconds={seekSeconds}
          autoplay={autoplay}
        />
      </div>
    );
  }

  if (!video) {
    return (
      <div className="border-y border-neutral-200 bg-neutral-50 px-4 py-10 text-sm text-neutral-500 sm:border">
        No video set for this lesson.
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden bg-black sm:border sm:border-neutral-200">
      <div className="pointer-events-none absolute right-3 top-3 z-10 bg-black/45 px-2 py-0.5 text-[10px] text-white/70">
        {studentEmail}
      </div>

      {video.provider === "file" ? (
        <div>
          <video
            ref={fileRef}
            controls
            className="aspect-video w-full"
            src={video.embedUrl}
            controlsList="nodownload"
            playsInline
          />
          <FileVideoControls videoRef={fileRef} />
        </div>
      ) : video.provider === "vimeo" ? (
        <iframe
          key={`vm-${seekSeconds}`}
          src={seekSeconds > 0 ? `${video.embedUrl.split("#")[0]}#t=${seekSeconds}s` : video.embedUrl}
          className="aspect-video w-full"
          title="Lesson video"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
        />
      ) : (
        <iframe
          src={video.embedUrl}
          className="aspect-video w-full"
          title="Lesson video"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
        />
      )}
    </div>
  );
}

function FileVideoControls({ videoRef }: { videoRef: React.RefObject<HTMLVideoElement> }) {
  const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
  return (
    <div className="flex items-center gap-2 bg-neutral-950 px-3 py-2 text-xs text-white">
      <span className="text-white/60">Speed</span>
      {speeds.map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => videoRef.current && (videoRef.current.playbackRate = s)}
          className="px-1.5 py-0.5 hover:bg-white/10"
        >
          {s}x
        </button>
      ))}
      <button
        type="button"
        onClick={() => {
          const el = videoRef.current as
            | (HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> })
            | null;
          el?.requestPictureInPicture?.();
        }}
        className="ml-auto inline-flex items-center gap-1 px-1.5 py-0.5 hover:bg-white/10"
      >
        <PictureInPicture className="h-3.5 w-3.5" /> PiP
      </button>
      <button
        type="button"
        onClick={() => videoRef.current?.requestFullscreen()}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 hover:bg-white/10"
      >
        <Maximize className="h-3.5 w-3.5" /> Full
      </button>
    </div>
  );
}

function ToolsDisclosure({
  title,
  children,
  defaultOpen = false,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-neutral-200">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-[48px] w-full items-center justify-between gap-3 py-3 text-left"
      >
        <span className="font-display text-sm font-bold text-neutral-900">{title}</span>
        <ChevronDown className={cn("h-4 w-4 text-neutral-400 transition", open && "rotate-180")} />
      </button>
      {open ? <div className="pb-4">{children}</div> : null}
    </div>
  );
}

function NotesPanel({ lessonId, note }: { lessonId: string; note: string }) {
  return (
    <ToolsDisclosure title="My notes" defaultOpen={Boolean(note)}>
      <p className="mb-3 text-xs text-neutral-500">Private to you — only visible on this lesson.</p>
      <form action={saveLessonNote} className="space-y-3">
        <input type="hidden" name="lesson_id" value={lessonId} />
        <Textarea
          name="content"
          rows={5}
          defaultValue={note}
          placeholder="Capture what you want to remember…"
          className="rounded-none border-neutral-200"
          aria-label="Lesson notes"
        />
        <Button type="submit" size="sm" className="rounded-none">
          Save notes
        </Button>
      </form>
    </ToolsDisclosure>
  );
}

function formatBookmarkTime(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function BookmarksPanel({ lessonId, bookmarks }: { lessonId: string; bookmarks: BookmarkType[] }) {
  const [m, setM] = useState("0");
  const [s, setS] = useState("0");

  return (
    <ToolsDisclosure title="Bookmarks" defaultOpen={bookmarks.length > 0}>
      <form action={addBookmark} className="mb-3 flex flex-wrap items-end gap-2">
        <input type="hidden" name="lesson_id" value={lessonId} />
        <input type="hidden" name="timestamp_seconds" value={String(Number(m) * 60 + Number(s))} />
        <div className="w-16">
          <label className="mb-1 block text-xs text-neutral-500">Min</label>
          <Input value={m} onChange={(e) => setM(e.target.value)} type="number" min={0} className="h-10 rounded-none" />
        </div>
        <div className="w-16">
          <label className="mb-1 block text-xs text-neutral-500">Sec</label>
          <Input
            value={s}
            onChange={(e) => setS(e.target.value)}
            type="number"
            min={0}
            max={59}
            className="h-10 rounded-none"
          />
        </div>
        <Input name="label" placeholder="Label (optional)" className="h-10 min-w-[8rem] flex-1 rounded-none" />
        <Button type="submit" size="sm" variant="outline" className="h-10 rounded-none">
          <Bookmark className="h-4 w-4" />
          Save
        </Button>
      </form>
      <ul className="divide-y divide-neutral-100">
        {bookmarks.map((b) => (
          <li key={b.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
            <Link
              href={`/lessons/${lessonId}?t=${b.timestamp_seconds}`}
              className="min-w-0 font-medium text-neutral-900 hover:text-brand"
              title="Jump to this moment"
            >
              <span className="tabular-nums">{formatBookmarkTime(b.timestamp_seconds)}</span>
              {b.label ? <span className="text-neutral-500"> · {b.label}</span> : null}
            </Link>
            <form action={deleteBookmark}>
              <input type="hidden" name="id" value={b.id} />
              <input type="hidden" name="lesson_id" value={lessonId} />
              <button type="submit" className="text-xs font-medium text-neutral-500 hover:text-brand">
                Remove
              </button>
            </form>
          </li>
        ))}
        {bookmarks.length === 0 ? (
          <li className="py-1 text-sm text-neutral-500">No bookmarks yet.</li>
        ) : null}
      </ul>
    </ToolsDisclosure>
  );
}
