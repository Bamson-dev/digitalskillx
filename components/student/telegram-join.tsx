"use client";

import { useState } from "react";
import { Send, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  TELEGRAM_BUTTON_LABEL,
  TELEGRAM_CARD_LINE,
  TELEGRAM_CARD_TITLE,
  TELEGRAM_FIRST_LESSON_LINE,
  TELEGRAM_REMINDER_LINE,
} from "@/lib/telegram-visibility";

function trackTelegramClick(courseId: string | null, surface: string) {
  try {
    const body = JSON.stringify({ courseId, surface });
    if (navigator.sendBeacon) {
      navigator.sendBeacon(
        "/api/telegram-click",
        new Blob([body], { type: "application/json" }),
      );
    } else {
      void fetch("/api/telegram-click", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
      });
    }
  } catch {
    // Tracking never blocks joining.
  }
}

export function TelegramJoinButton({
  url,
  courseId,
  surface,
  className,
}: {
  url: string;
  courseId?: string | null;
  surface: string;
  className?: string;
}) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => trackTelegramClick(courseId ?? null, surface)}
      className={cn(
        "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#229ED9] px-5 py-2.5 text-sm font-bold text-white transition hover:bg-[#1d8fc7]",
        className,
      )}
    >
      <Send className="h-4 w-4" aria-hidden />
      {TELEGRAM_BUTTON_LABEL}
    </a>
  );
}

/** Dashboard card, shown once above the course list. */
export function TelegramJoinCard({
  url,
  courseId,
}: {
  url: string;
  courseId?: string | null;
}) {
  return (
    <section
      aria-labelledby="telegram-join-heading"
      className="rounded-2xl border border-sky-200 bg-gradient-to-br from-sky-50 via-white to-sky-50 p-5 shadow-sm sm:p-6"
    >
      <div className="flex items-start gap-4">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#229ED9] text-white shadow-sm">
          <Users className="h-5 w-5" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <h2
            id="telegram-join-heading"
            className="font-display text-lg font-bold text-neutral-950 sm:text-xl"
          >
            {TELEGRAM_CARD_TITLE}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-neutral-600">
            {TELEGRAM_CARD_LINE}
          </p>
          <TelegramJoinButton
            url={url}
            courseId={courseId}
            surface="dashboard"
            className="mt-4 w-full sm:w-auto"
          />
        </div>
      </div>
    </section>
  );
}

/** Compact banner for the course page top, lesson sidebar, and mobile strip. */
export function TelegramJoinBanner({
  url,
  courseId,
  surface,
  className,
}: {
  url: string;
  courseId?: string | null;
  surface: string;
  className?: string;
}) {
  return (
    <section
      aria-label={TELEGRAM_CARD_TITLE}
      className={cn(
        "flex flex-wrap items-center gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-neutral-950">{TELEGRAM_CARD_TITLE}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-neutral-600">
          {TELEGRAM_CARD_LINE}
        </p>
      </div>
      <TelegramJoinButton url={url} courseId={courseId} surface={surface} />
    </section>
  );
}

/** Welcome block at the top of the first lesson. */
export function TelegramFirstLessonBlock({
  url,
  courseId,
}: {
  url: string;
  courseId?: string | null;
}) {
  return (
    <section
      aria-label={TELEGRAM_CARD_TITLE}
      className="mx-4 rounded-xl border border-sky-200 bg-sky-50 px-4 py-4 sm:mx-0"
    >
      <p className="text-sm font-semibold leading-relaxed text-neutral-900">
        {TELEGRAM_FIRST_LESSON_LINE}
      </p>
      <TelegramJoinButton
        url={url}
        courseId={courseId}
        surface="first_lesson"
        className="mt-3 w-full sm:w-auto"
      />
    </section>
  );
}

/** One-time reminder after the first lesson is completed. */
export function TelegramJoinReminder({
  url,
  courseId,
}: {
  url: string;
  courseId?: string | null;
}) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;

  const dismiss = () => {
    setHidden(true);
    void fetch("/api/telegram-reminder", { method: "POST", keepalive: true }).catch(
      () => undefined,
    );
  };

  return (
    <section
      aria-label={TELEGRAM_CARD_TITLE}
      className="mx-4 flex flex-wrap items-center gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 sm:mx-0"
    >
      <p className="min-w-0 flex-1 text-sm font-semibold text-neutral-900">
        {TELEGRAM_REMINDER_LINE}
      </p>
      <TelegramJoinButton url={url} courseId={courseId} surface="reminder" />
      <button
        type="button"
        onClick={dismiss}
        className="inline-flex min-h-[44px] items-center rounded-lg border border-neutral-300 bg-white px-4 text-sm font-semibold text-neutral-800 hover:border-neutral-400"
      >
        I&apos;ve joined
      </button>
    </section>
  );
}
