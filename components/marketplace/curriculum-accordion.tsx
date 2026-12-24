"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  displayStudentLessonTitle,
  displayStudentModuleTitle,
  formatLessonDuration,
} from "@/lib/lesson-display";

type Lesson = {
  id: string;
  title: string;
  position: number;
  lesson_type?: string;
  duration_seconds?: number | null;
};
type Module = { id: string; title: string; position: number; lessons: Lesson[] };

export function CurriculumAccordion({ modules }: { modules: Module[] }) {
  const [openId, setOpenId] = useState<string | null>(modules[0]?.id ?? null);

  if (modules.length === 0) {
    return <p className="text-sm text-neutral-700">Curriculum coming soon.</p>;
  }

  const totalLessons = modules.reduce((n, m) => n + (m.lessons?.length ?? 0), 0);

  return (
    <div>
      <p className="mb-6 text-sm text-neutral-700">
        <span className="font-semibold tabular-nums text-neutral-800">{modules.length}</span> modules ·{" "}
        <span className="font-semibold tabular-nums text-neutral-800">{totalLessons}</span> lessons
      </p>
      <div className="divide-y divide-neutral-200 border-y border-neutral-200">
        {modules.map((m, index) => {
          const lessons = [...(m.lessons ?? [])].sort((a, b) => a.position - b.position);
          const isOpen = openId === m.id;
          return (
            <div key={m.id}>
              <button
                type="button"
                onClick={() => setOpenId(isOpen ? null : m.id)}
                className="flex min-h-[52px] w-full items-center justify-between gap-3 py-4 text-left transition hover:bg-neutral-50"
              >
                <span className="flex min-w-0 items-baseline gap-4">
                  <span className="shrink-0 font-display text-sm tabular-nums text-neutral-600">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <span className="font-display font-semibold text-neutral-900">
                    {displayStudentModuleTitle(m.title) ?? `Module ${index + 1}`}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-3 text-xs text-neutral-700">
                  {lessons.length} lessons
                  <ChevronDown
                    className={cn("h-4 w-4 transition", isOpen && "rotate-180")}
                  />
                </span>
              </button>
              {isOpen ? (
                <ul className="border-t border-neutral-100 bg-neutral-50/50 pb-3 pl-10 pr-2">
                  {lessons.map((l, lessonIndex) => {
                    const duration = formatLessonDuration(l.duration_seconds);
                    return (
                      <li
                        key={l.id}
                        className="flex min-h-[44px] items-center justify-between gap-3 py-2.5 text-sm"
                      >
                        <span className="min-w-0 flex-1 text-left text-neutral-800">
                          {displayStudentLessonTitle(l.title, `Lesson ${lessonIndex + 1}`)}
                        </span>
                        {duration ? (
                          <span className="shrink-0 text-xs tabular-nums text-neutral-700">
                            {duration}
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
