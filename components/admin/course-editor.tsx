"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import { CourseSettingsForm } from "@/components/admin/course-settings-form";
import Link from "next/link";
import { Plus, Trash2, ChevronDown, ChevronUp, GripVertical, Save, HelpCircle } from "lucide-react";
import { Card, CardHeader } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/auth/submit-button";
import { useToast } from "@/components/ui/toast";
import { LessonAttachmentsPanel } from "@/components/admin/lesson-attachments-panel";
import { CourseResourcesPanel } from "@/components/admin/course-resources-panel";
import { CourseSalesPagePanel } from "@/components/admin/course-sales-page-panel";
import { CourseRecommendationsPanel } from "@/components/admin/course-recommendations-panel";
import type { AttachmentDisplay } from "@/lib/lesson-attachments-shared";
import type { Course, CourseCategory, Lesson, Module } from "@/types/database";
import type { CertificateTemplateKey } from "@/lib/certificate-templates";
import { getBrokenLessonFlags } from "@/lib/broken-lessons-shared";
import { comingSoonAvailableAtInputValue } from "@/lib/lesson-coming-soon";
import {
  deleteCourse,
  createModule,
  renameModule,
  deleteModule,
  createLesson,
  updateLesson,
  persistCurriculumLayout,
} from "@/app/(admin)/admin/(panel)/courses/actions";

function LessonSaveButton() {
  const { pending } = useFormStatus();
  const { toast } = useToast();
  const wasPending = useRef(false);
  const [label, setLabel] = useState("Save lesson");

  useEffect(() => {
    if (wasPending.current && !pending) {
      toast("Lesson saved successfully.", "success");
      setLabel("Saved");
      const t = window.setTimeout(() => setLabel("Save lesson"), 2000);
      wasPending.current = false;
      return () => window.clearTimeout(t);
    }
    wasPending.current = pending;
  }, [pending, toast]);

  return (
    <Button type="submit" size="sm" disabled={pending}>
      <Save className="h-4 w-4" /> {pending ? "Saving…" : label}
    </Button>
  );
}

async function deleteLessonsViaApi(courseId: string, lessonIds: string[]) {
  const response = await fetch("/api/admin/lessons", {
    method: "DELETE",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ courseId, lessonIds }),
  });
  const json = (await response.json()) as { error?: string; deleted?: number };
  if (!response.ok) {
    throw new Error(json.error ?? "Could not delete lessons.");
  }
}

type ModuleWithLessons = Module & { lessons: Lesson[] };

const LESSON_TYPES: { value: Lesson["lesson_type"]; label: string }[] = [
  { value: "video", label: "Video (YouTube/Vimeo/upload)" },
  { value: "pdf", label: "PDF" },
  { value: "text", label: "Text" },
  { value: "audio", label: "Audio" },
  { value: "slides", label: "Slides (Google/Canva)" },
  { value: "download", label: "File download" },
  { value: "embed", label: "Embedded website" },
];

export function CourseEditor({
  course,
  modules,
  categories,
  globalDefaultTemplateKey,
  lessonAttachments,
  courseResources,
  allCourses = [],
}: {
  course: Course;
  modules: ModuleWithLessons[];
  categories: Pick<CourseCategory, "id" | "name" | "template_key">[];
  globalDefaultTemplateKey: CertificateTemplateKey;
  lessonAttachments: Record<string, AttachmentDisplay[]>;
  courseResources: AttachmentDisplay[];
  allCourses?: Array<{ id: string; title: string }>;
}) {
  return (
    <div className="space-y-6">
      {/* Primary: identity, pricing, status, save */}
      <CourseSettingsForm
        course={course}
        categories={categories}
        globalDefaultTemplateKey={globalDefaultTemplateKey}
      />
      {/* Curriculum is the next primary workflow */}
      <CurriculumCard courseId={course.id} modules={modules} lessonAttachments={lessonAttachments} />
      <CourseSalesPagePanel
        course={{
          id: course.id,
          title: course.title,
          description: course.description,
          short_description: course.short_description,
          thumbnail_url: course.thumbnail_url,
          price_ngn: course.price_ngn,
          price_usd: course.price_usd,
          learning_outcomes: course.learning_outcomes ?? [],
          instructor_name: course.instructor_name,
          instructor_bio: course.instructor_bio,
          modules: modules.map((m) => ({
            id: m.id,
            title: m.title,
            position: m.position,
            lessons: (m.lessons ?? []).map((l) => ({
              id: l.id,
              title: l.title,
              position: l.position,
              lesson_type: l.lesson_type,
            })),
          })),
        }}
      />
      <CourseRecommendationsPanel courseId={course.id} allCourses={allCourses} />
      {/* Secondary: downloads / attachments */}
      <details className="group rounded-xl border border-dashed border-app bg-white open:shadow-sm">
        <summary className="cursor-pointer list-none px-5 py-4 font-semibold marker:content-none">
          <span className="flex items-center justify-between gap-2">
            Course resources
            <span className="text-sm font-normal text-muted group-open:hidden">Show</span>
            <span className="hidden text-sm font-normal text-muted group-open:inline">Hide</span>
          </span>
          <p className="mt-0.5 text-sm font-normal text-muted">
            Optional downloads and files for the whole course.
          </p>
        </summary>
        <div className="border-t border-app px-5 pb-5 pt-4">
          <CourseResourcesPanel courseId={course.id} resources={courseResources} />
        </div>
      </details>
      <DangerZone courseId={course.id} />
    </div>
  );
}

function sortModules(list: ModuleWithLessons[]) {
  return [...list]
    .sort((a, b) => a.position - b.position)
    .map((courseModule) => ({
      ...courseModule,
      lessons: [...(courseModule.lessons ?? [])].sort((a, b) => a.position - b.position),
    }));
}

function CurriculumCard({
  courseId,
  modules,
  lessonAttachments,
}: {
  courseId: string;
  modules: ModuleWithLessons[];
  lessonAttachments: Record<string, AttachmentDisplay[]>;
}) {
  const [layout, setLayout] = useState(() => sortModules(modules));
  const [dragging, setDragging] = useState<{ type: "lesson" | "module"; id: string } | null>(null);
  const [dropHint, setDropHint] = useState<{ moduleId: string; index: number } | null>(null);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    setLayout(sortModules(modules));
  }, [modules]);

  function persist(next: ModuleWithLessons[]) {
    setLayout(next);
    startTransition(async () => {
      await persistCurriculumLayout(
        courseId,
        next.map((courseModule) => ({
          moduleId: courseModule.id,
          lessonIds: courseModule.lessons.map((lesson) => lesson.id),
        })),
      );
    });
  }

  function findLesson(lessonId: string) {
    for (const courseModule of layout) {
      const index = courseModule.lessons.findIndex((lesson) => lesson.id === lessonId);
      if (index >= 0) return { courseModule, index, lesson: courseModule.lessons[index] };
    }
    return null;
  }

  function moveLesson(lessonId: string, targetModuleId: string, insertIndex: number) {
    const found = findLesson(lessonId);
    if (!found) return;
    const next = layout.map((courseModule) => ({
      ...courseModule,
      lessons: [...courseModule.lessons],
    }));
    const source = next.find((courseModule) => courseModule.id === found.courseModule.id);
    const target = next.find((courseModule) => courseModule.id === targetModuleId);
    if (!source || !target) return;
    const [moved] = source.lessons.splice(found.index, 1);
    let index = insertIndex;
    if (source.id === target.id && found.index < index) index -= 1;
    index = Math.max(0, Math.min(index, target.lessons.length));
    target.lessons.splice(index, 0, { ...moved, module_id: target.id });
    persist(next);
  }

  function moveModule(sourceId: string, targetId: string) {
    if (sourceId === targetId) return;
    const from = layout.findIndex((courseModule) => courseModule.id === sourceId);
    const to = layout.findIndex((courseModule) => courseModule.id === targetId);
    if (from < 0 || to < 0) return;
    const next = [...layout];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    persist(next);
  }

  function onLessonDragStart(event: React.DragEvent, lessonId: string) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", `lesson:${lessonId}`);
    setDragging({ type: "lesson", id: lessonId });
  }

  function onModuleDragStart(event: React.DragEvent, moduleId: string) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", `module:${moduleId}`);
    setDragging({ type: "module", id: moduleId });
  }

  function payload(event: React.DragEvent) {
    const raw = event.dataTransfer.getData("text/plain");
    if (raw.startsWith("lesson:")) return { type: "lesson" as const, id: raw.slice(7) };
    if (raw.startsWith("module:")) return { type: "module" as const, id: raw.slice(7) };
    if (dragging) return dragging;
    return null;
  }

  return (
    <Card id="course-curriculum">
      <CardHeader
        title="Curriculum"
        description="Add modules and lessons. Drag a lesson into any module or any position. Drag modules to reorder them."
      />
      <div className="space-y-4">
        {layout.map((courseModule) => (
          <ModuleBlock
            key={courseModule.id}
            courseId={courseId}
            courseModule={courseModule}
            lessonAttachments={lessonAttachments}
            dragging={dragging}
            dropHint={dropHint}
            isPending={isPending}
            onLessonDragStart={onLessonDragStart}
            onModuleDragStart={onModuleDragStart}
            onDragEnd={() => {
              setDragging(null);
              setDropHint(null);
            }}
            onLessonDragOver={(index) => {
              if (dragging?.type === "lesson") setDropHint({ moduleId: courseModule.id, index });
            }}
            onDropOnLesson={(event, lessonId) => {
              event.preventDefault();
              const data = payload(event);
              setDragging(null);
              setDropHint(null);
              if (!data) return;
              if (data.type === "module") {
                moveModule(data.id, courseModule.id);
                return;
              }
              const at = courseModule.lessons.findIndex((lesson) => lesson.id === lessonId);
              moveLesson(data.id, courseModule.id, at < 0 ? courseModule.lessons.length : at);
            }}
            onDropOnModule={(event, atEnd) => {
              event.preventDefault();
              const data = payload(event);
              setDragging(null);
              setDropHint(null);
              if (!data) return;
              if (data.type === "module") {
                moveModule(data.id, courseModule.id);
                return;
              }
              moveLesson(data.id, courseModule.id, atEnd ? courseModule.lessons.length : 0);
            }}
            onMoveLesson={(lessonId, toIndex) => moveLesson(lessonId, courseModule.id, toIndex)}
          />
        ))}
      </div>

      <form action={createModule} className="mt-4 flex gap-2">
        <input type="hidden" name="course_id" value={courseId} />
        <Input name="title" placeholder="New module title" />
        <SubmitButton variant="outline" pendingText="Adding…">
          <Plus className="h-4 w-4" /> Module
        </SubmitButton>
      </form>
    </Card>
  );
}

function ModuleBlock({
  courseId,
  courseModule,
  lessonAttachments,
  dragging,
  dropHint,
  isPending,
  onLessonDragStart,
  onModuleDragStart,
  onDragEnd,
  onLessonDragOver,
  onDropOnLesson,
  onDropOnModule,
  onMoveLesson,
}: {
  courseId: string;
  courseModule: ModuleWithLessons;
  lessonAttachments: Record<string, AttachmentDisplay[]>;
  dragging: { type: "lesson" | "module"; id: string } | null;
  dropHint: { moduleId: string; index: number } | null;
  isPending: boolean;
  onLessonDragStart: (event: React.DragEvent, lessonId: string) => void;
  onModuleDragStart: (event: React.DragEvent, moduleId: string) => void;
  onDragEnd: () => void;
  onLessonDragOver: (index: number) => void;
  onDropOnLesson: (event: React.DragEvent, lessonId: string) => void;
  onDropOnModule: (event: React.DragEvent, atEnd: boolean) => void;
  onMoveLesson: (lessonId: string, toIndex: number) => void;
}) {
  const router = useRouter();
  const lessons = courseModule.lessons ?? [];
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkPending, startBulk] = useTransition();
  const lessonIdsKey = lessons.map((lesson) => lesson.id).join(",");

  useEffect(() => {
    setSelectedIds(new Set());
  }, [courseModule.id, lessonIdsKey]);

  function toggleLessonSelection(lessonId: string, checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(lessonId);
      else next.delete(lessonId);
      return next;
    });
  }

  function toggleSelectAll(checked: boolean) {
    setSelectedIds(checked ? new Set(lessons.map((lesson) => lesson.id)) : new Set());
  }

  function deleteSelectedLessons() {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    const label = ids.length === 1 ? "1 lesson" : `${ids.length} lessons`;
    if (!confirm(`Delete ${label} from "${courseModule.title}"? This cannot be undone.`)) return;

    setBulkError(null);
    startBulk(async () => {
      try {
        await deleteLessonsViaApi(courseId, ids);
        setSelectedIds(new Set());
        router.refresh();
      } catch (err) {
        setBulkError(err instanceof Error ? err.message : "Could not delete lessons.");
      }
    });
  }

  const acceptingLesson = dragging?.type === "lesson";
  const isDropTarget = dropHint?.moduleId === courseModule.id;

  return (
    <div
      className={`rounded-lg border ${
        dragging?.type === "module" && dragging.id !== courseModule.id
          ? "border-dashed border-brand"
          : "border-app"
      }`}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (acceptingLesson) onLessonDragOver(lessons.length);
      }}
      onDrop={(event) => onDropOnModule(event, true)}
    >
      <div
        className="flex items-center gap-2 border-b border-app bg-brand-50/50 p-3"
        onDragOver={(event) => {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "move";
          if (acceptingLesson) onLessonDragOver(0);
        }}
        onDrop={(event) => {
          event.stopPropagation();
          onDropOnModule(event, false);
        }}
      >
        <div
          draggable
          onDragStart={(event) => onModuleDragStart(event, courseModule.id)}
          onDragEnd={onDragEnd}
          className="cursor-grab rounded p-1 text-muted hover:bg-brand-50 active:cursor-grabbing"
          aria-label={`Drag to reorder module ${courseModule.title}`}
        >
          <GripVertical className="h-4 w-4" />
        </div>
        <form action={renameModule} method="post" className="flex min-w-0 flex-1 items-center gap-2">
          <input type="hidden" name="id" value={courseModule.id} />
          <input type="hidden" name="course_id" value={courseId} />
          <Input name="title" defaultValue={courseModule.title} className="h-8 min-w-0" />
          <Button size="sm" variant="ghost" type="submit">
            Rename
          </Button>
        </form>
        <DeleteModuleButton courseId={courseId} moduleId={courseModule.id} moduleTitle={courseModule.title} />
      </div>

      {lessons.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-app bg-surface-muted/20 px-3 py-2 text-xs text-muted">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={selectedIds.size > 0 && selectedIds.size === lessons.length}
              onChange={(event) => toggleSelectAll(event.target.checked)}
              aria-label="Select all lessons in module"
            />
            Select all
          </label>
          {selectedIds.size > 0 ? (
            <Button
              size="sm"
              variant="danger"
              type="button"
              disabled={bulkPending}
              onClick={deleteSelectedLessons}
            >
              <Trash2 className="h-4 w-4" /> Delete selected ({selectedIds.size})
            </Button>
          ) : (
            <span>Drag a lesson here from any module. Check lessons to delete.</span>
          )}
        </div>
      ) : (
        <div
          className={`px-3 py-6 text-center text-sm ${
            isDropTarget ? "bg-brand-50 text-brand" : "text-muted"
          }`}
        >
          Drop a lesson here, or add one below.
        </div>
      )}
      {bulkError ? <p className="px-3 py-2 text-xs text-red-600">{bulkError}</p> : null}

      <div className="divide-y divide-[rgb(var(--border))]">
        {lessons.map((lesson, index) => (
          <LessonRow
            key={lesson.id}
            courseId={courseId}
            lesson={lesson}
            attachments={lessonAttachments[lesson.id] ?? []}
            index={index}
            isFirst={index === 0}
            isLast={index === lessons.length - 1}
            isDragging={dragging?.type === "lesson" && dragging.id === lesson.id}
            dropBefore={isDropTarget && dropHint?.index === index}
            isPending={isPending || bulkPending}
            selected={selectedIds.has(lesson.id)}
            onToggleSelect={(checked) => toggleLessonSelection(lesson.id, checked)}
            onMoveUp={() => onMoveLesson(lesson.id, Math.max(0, index - 1))}
            onMoveDown={() => onMoveLesson(lesson.id, index + 2)}
            onDragStart={(event) => onLessonDragStart(event, lesson.id)}
            onDragOver={(event) => {
              event.preventDefault();
              event.stopPropagation();
              event.dataTransfer.dropEffect = "move";
              onLessonDragOver(index);
            }}
            onDrop={(event) => {
              event.stopPropagation();
              onDropOnLesson(event, lesson.id);
            }}
            onDragEnd={onDragEnd}
          />
        ))}
      </div>

      <form action={createLesson} className="flex gap-2 p-3" onDragOver={(event) => event.preventDefault()}>
        <input type="hidden" name="module_id" value={courseModule.id} />
        <input type="hidden" name="course_id" value={courseId} />
        <Input name="title" placeholder="New lesson title" className="h-8" />
        <Select name="lesson_type" className="h-8 w-40">
          {LESSON_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </Select>
        <SubmitButton size="sm" variant="outline" pendingText="…">
          <Plus className="h-4 w-4" /> Lesson
        </SubmitButton>
      </form>
    </div>
  );
}

function LessonRow({
  courseId,
  lesson,
  attachments,
  index,
  isFirst,
  isLast,
  isDragging,
  dropBefore,
  isPending,
  selected,
  onToggleSelect,
  onMoveUp,
  onMoveDown,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  courseId: string;
  lesson: Lesson;
  attachments: AttachmentDisplay[];
  index: number;
  isFirst: boolean;
  isLast: boolean;
  isDragging: boolean;
  dropBefore?: boolean;
  isPending: boolean;
  selected: boolean;
  onToggleSelect: (checked: boolean) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDragStart: (event: React.DragEvent) => void;
  onDragOver: (event: React.DragEvent) => void;
  onDrop: (event: React.DragEvent) => void;
  onDragEnd: () => void;
}) {
  const [open, setOpen] = useState(false);
  const brokenFlags = getBrokenLessonFlags(lesson);
  const displayTitle = lesson.title?.trim() || "(no title)";

  return (
    <div
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={`${isDragging ? "bg-brand-50/80 opacity-60" : ""} ${isPending ? "opacity-80" : ""} ${selected ? "bg-red-50/40" : ""} ${dropBefore ? "border-t-2 border-brand" : ""}`}
    >
      <div
        draggable
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        className="flex cursor-grab items-center gap-1 px-2 py-2 active:cursor-grabbing"
      >
        <input
          type="checkbox"
          checked={selected}
          onChange={(event) => onToggleSelect(event.target.checked)}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          className="h-4 w-4 shrink-0 rounded border-neutral-300 text-brand focus:ring-brand"
          aria-label={`Select ${lesson.title}`}
        />

        <div
          className="rounded p-1 text-muted hover:bg-brand-50"
          aria-hidden
        >
          <GripVertical className="h-4 w-4" />
        </div>

        <div className="flex flex-col" onMouseDown={(event) => event.stopPropagation()}>
          <button
            type="button"
            onClick={onMoveUp}
            disabled={isFirst || isPending}
            className="rounded p-0.5 text-muted hover:bg-brand-50 disabled:opacity-30"
            aria-label="Move lesson up"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onMoveDown}
            disabled={isLast || isPending}
            className="rounded p-0.5 text-muted hover:bg-brand-50 disabled:opacity-30"
            aria-label="Move lesson down"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 items-center justify-between text-left text-sm hover:text-brand"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">
              {lesson.lesson_type}
            </span>
            <span className="truncate">{displayTitle}</span>
            {lesson.is_coming_soon ? (
              <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-900">
                Coming soon
              </span>
            ) : null}
            {brokenFlags.length > 0 ? (
              <span
                className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-900"
                title={brokenFlags.join(", ")}
              >
                Broken
              </span>
            ) : null}
            {lesson.youtube_video_id ? (
              <span className="shrink-0 rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-red-700">
                YouTube
              </span>
            ) : null}
            {attachments.length > 0 ? (
              <span className="shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand">
                {attachments.length} file{attachments.length === 1 ? "" : "s"}
              </span>
            ) : null}
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>

        <div onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
          <DeleteLessonButton
            courseId={courseId}
            lessonId={lesson.id}
            lessonTitle={lesson.title}
            variant="icon"
          />
        </div>
      </div>

      {open ? (
        <div className="border-t border-app bg-card">
          <form action={updateLesson} className="grid gap-3 p-3 sm:grid-cols-2">
          <input type="hidden" name="id" value={lesson.id} />
          <input type="hidden" name="course_id" value={courseId} />
          <div className="sm:col-span-2">
            <Label>Title</Label>
            <Input name="title" defaultValue={lesson.title} />
          </div>
          <div className="sm:col-span-2">
            <Label>Description (shows under the lesson title)</Label>
            <Textarea name="description" rows={2} defaultValue={lesson.description ?? ""} />
          </div>
          <div>
            <Label>Type</Label>
            <Select name="lesson_type" defaultValue={lesson.lesson_type}>
              {LESSON_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label>Duration (minutes)</Label>
            <Input
              name="duration_minutes"
              type="number"
              min={0}
              step={1}
              defaultValue={lesson.duration_seconds ? Math.round(lesson.duration_seconds / 60) : ""}
            />
          </div>
          <div className="sm:col-span-2">
            <Label>Content URL (video/PDF/audio/embed)</Label>
            <Input name="content_url" defaultValue={lesson.content_url ?? ""} placeholder="https://youtube.com/watch?v=…" />
          </div>
          <div className="sm:col-span-2">
            <Label>Text content (shows below the video for students)</Label>
            <Textarea name="content_text" rows={3} defaultValue={lesson.content_text ?? ""} />
            <p className="mt-1 text-xs text-muted">
              Appears on the student lesson page under the video as Lesson notes. Leave blank to
              show nothing.
            </p>
          </div>
          <div>
            <Label>Required watch %</Label>
            <Input name="required_watch_pct" type="number" min={0} max={100} defaultValue={lesson.required_watch_pct} />
          </div>
          <div>
            <Label>Drip (days after enrollment)</Label>
            <Input name="drip_days" type="number" min={0} defaultValue={lesson.drip_days ?? ""} />
          </div>
          <div className="flex items-center gap-4 sm:col-span-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="is_free_preview" defaultChecked={lesson.is_free_preview} />
              Free preview
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="is_locked" defaultChecked={lesson.is_locked} />
              Locked until previous complete
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="is_coming_soon" defaultChecked={lesson.is_coming_soon} />
              Coming soon
            </label>
          </div>

          <div className="sm:col-span-2 rounded-xl border border-amber-200/80 bg-amber-50/50 p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-amber-900">Coming soon</p>
            <p className="mt-1 text-sm text-neutral-700">
              Students see this lesson in the list and can open it, but content is replaced with a
              Coming Soon page until you turn this off.
            </p>
            <div className="mt-3">
              <Label htmlFor={`coming_soon_available_at_${lesson.id}`}>
                Expected availability (optional)
              </Label>
              <Input
                id={`coming_soon_available_at_${lesson.id}`}
                name="coming_soon_available_at"
                type="datetime-local"
                defaultValue={comingSoonAvailableAtInputValue(lesson.coming_soon_available_at)}
              />
              <p className="mt-1 text-xs text-muted">
                Shown to students on the Coming Soon page. Leave blank if the date is not set yet.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
            <div className="flex flex-wrap items-center gap-3">
              <LessonSaveButton />
              <Link
                href={`/admin/quizzes/${lesson.id}`}
                className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline"
              >
                <HelpCircle className="h-4 w-4" /> Manage quiz
              </Link>
            </div>
          </div>
          </form>

          <div className="border-t border-app p-3">
            <LessonAttachmentsPanel
              courseId={courseId}
              lessonId={lesson.id}
              attachments={attachments}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function DeleteModuleButton({
  courseId,
  moduleId,
  moduleTitle,
}: {
  courseId: string;
  moduleId: string;
  moduleTitle: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function onDelete() {
    const label = moduleTitle.trim() || "this module";
    if (!confirm(`Delete "${label}" and all its lessons? This cannot be undone.`)) return;

    setError(null);
    startTransition(async () => {
      try {
        const formData = new FormData();
        formData.set("id", moduleId);
        formData.set("course_id", courseId);
        await deleteModule(formData);
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not delete module.");
      }
    });
  }

  return (
    <div className="relative z-10 flex shrink-0 flex-col items-end gap-1">
      <button
        type="button"
        disabled={isPending}
        onClick={onDelete}
        aria-label="Delete module"
        className="rounded p-1.5 text-red-600 hover:bg-red-50 disabled:opacity-50"
      >
        <Trash2 className="h-4 w-4" />
      </button>
      {error ? <p className="max-w-[12rem] text-right text-xs text-red-600">{error}</p> : null}
    </div>
  );
}

function DeleteLessonButton({
  courseId,
  lessonId,
  lessonTitle,
  variant = "button",
}: {
  courseId: string;
  lessonId: string;
  lessonTitle: string;
  variant?: "button" | "icon";
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function onDelete() {
    const label = lessonTitle.trim() || "this lesson";
    if (!confirm(`Delete "${label}"? This cannot be undone.`)) return;

    setError(null);
    startTransition(async () => {
      try {
        await deleteLessonsViaApi(courseId, [lessonId]);
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not delete lesson.");
      }
    });
  }

  if (variant === "icon") {
    return (
      <div className="relative z-10 flex shrink-0 flex-col items-end gap-1">
        <button
          type="button"
          disabled={isPending}
          onClick={onDelete}
          aria-label={`Delete ${lessonTitle}`}
          title={`Delete "${lessonTitle}"`}
          className="inline-flex items-center gap-1 rounded px-2 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50"
        >
          <Trash2 className="h-4 w-4" />
          <span className="hidden sm:inline">Delete</span>
        </button>
        {error ? <p className="max-w-[12rem] text-right text-xs text-red-600">{error}</p> : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button size="sm" variant="danger" type="button" disabled={isPending} onClick={onDelete}>
        <Trash2 className="h-4 w-4" /> Delete
      </Button>
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
    </div>
  );
}

function DangerZone({ courseId }: { courseId: string }) {
  return (
    <details className="group rounded-xl border border-red-200 bg-red-50/30 open:bg-white">
      <summary className="cursor-pointer list-none px-5 py-4 marker:content-none">
        <span className="flex items-center justify-between gap-2">
          <span>
            <span className="font-semibold text-red-800">Danger zone</span>
            <span className="mt-0.5 block text-sm font-normal text-muted">
              Permanently delete this course and all related progress.
            </span>
          </span>
          <span className="text-sm font-normal text-muted group-open:hidden">Show</span>
          <span className="hidden text-sm font-normal text-muted group-open:inline">Hide</span>
        </span>
      </summary>
      <div className="border-t border-red-100 px-5 pb-5 pt-4">
        <form
          action={deleteCourse}
          onSubmit={(e) => {
            if (
              !confirm(
                "Delete this course permanently? Modules, lessons, and student progress will be removed. This cannot be undone.",
              )
            ) {
              e.preventDefault();
            }
          }}
        >
          <input type="hidden" name="id" value={courseId} />
          <Button variant="danger" type="submit">
            <Trash2 className="h-4 w-4" /> Delete course
          </Button>
        </form>
      </div>
    </details>
  );
}
