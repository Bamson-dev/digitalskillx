#!/usr/bin/env node
/**
 * WebinarJam-style student YouTube player, offline.
 * Covers the pure player logic (playerVars, seek, resume, completion,
 * end screen, locking, secret stripping) and the wiring contracts that
 * keep the video id out of page HTML and behind enrolment.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFile(join(root, rel), "utf8");

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok  ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const player = await import("@/lib/youtube-player");
const { computeLockedLessonIds } = await import("@/lib/lesson-locking");
const { buildContinuitySnapshot } = await import("@/lib/course-continuity/snapshot");

await test("playerVars match the spec exactly", () => {
  assert.deepEqual(player.youtubePlayerVars(), {
    controls: 0,
    rel: 0,
    disablekb: 1,
    iv_load_policy: 3,
    playsinline: 1,
    fs: 0,
    modestbranding: 1,
    enablejsapi: 1,
    origin: "https://digitalskillx.com",
  });
  assert.equal(player.YOUTUBE_NOCOOKIE_HOST, "https://www.youtube-nocookie.com");
  assert.deepEqual([...player.PLAYER_SPEEDS], [0.75, 1, 1.25, 1.5, 1.75, 2]);
  assert.equal(player.RESUME_SAVE_INTERVAL_MS, 10_000);
  assert.equal(player.CONTROLS_HIDE_AFTER_MS, 3_000);
  assert.equal(player.NEXT_LESSON_COUNTDOWN_SECONDS, 5);
  assert.equal(player.END_SCREEN_LEAD_SECONDS, 0.5);
});

await test("every existing and future YouTube lesson shape is detected", () => {
  // Imported lessons: id column set.
  assert.equal(
    player.isYoutubeLesson({ lesson_type: "video", youtube_video_id: "dQw4w9WgXcQ", content_url: null }),
    true,
  );
  // Manual lessons: only a URL, in any common format.
  for (const url of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
  ]) {
    assert.equal(player.isYoutubeLesson({ lesson_type: "video", content_url: url }), true, url);
    assert.equal(player.isYoutubeLesson({ lesson_type: "embed", content_url: url }), true, url);
  }
  assert.equal(player.isYoutubeLesson({ lesson_type: "video", content_url: "https://cdn.example.com/a.mp4" }), false);
  assert.equal(player.isYoutubeLesson({ lesson_type: "pdf", content_url: "https://youtu.be/dQw4w9WgXcQ" }), false);
  assert.equal(player.isYoutubeLesson(null), false);
  assert.equal(
    player.youtubeVideoIdForLesson({ youtube_video_id: "dQw4w9WgXcQ", content_url: "https://youtu.be/aaaaaaaaaaa" }),
    "dQw4w9WgXcQ",
  );
});

await test("stripping removes the id and YouTube URL, keeps other content", () => {
  const stripped = player.stripLessonVideoSecrets({
    id: "l1",
    lesson_type: "video",
    youtube_video_id: "dQw4w9WgXcQ",
    content_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    title: "Lesson",
  });
  assert.equal(stripped.youtube_video_id, null);
  assert.equal(stripped.content_url, null);
  assert.equal(JSON.stringify(stripped).includes("dQw4w9WgXcQ"), false);

  const file = player.stripLessonVideoSecrets({
    lesson_type: "video",
    youtube_video_id: null,
    content_url: "https://cdn.example.com/a.mp4",
  });
  assert.equal(file.content_url, "https://cdn.example.com/a.mp4");
});

await test("seek, double-tap zones and time formatting", () => {
  assert.equal(player.seekTarget(30, -10, 100), 20);
  assert.equal(player.seekTarget(5, -10, 100), 0);
  assert.equal(player.seekTarget(95, 10, 100), 100);
  assert.equal(player.doubleTapAction(0.1), "back");
  assert.equal(player.doubleTapAction(0.5), "toggle");
  assert.equal(player.doubleTapAction(0.9), "forward");
  assert.equal(player.formatPlayerTime(0), "0:00");
  assert.equal(player.formatPlayerTime(65), "1:05");
  assert.equal(player.formatPlayerTime(3725), "1:02:05");
});

await test("completion at 90% and end screen half a second before the end", () => {
  assert.equal(player.watchPercentage(89, 100), 89);
  assert.equal(player.isCompleteAt(89, 100), false);
  assert.equal(player.isCompleteAt(90, 100), true);
  assert.equal(player.isCompleteAt(100, 100), true);
  assert.equal(player.shouldShowEndScreen(99.4, 100), false);
  assert.equal(player.shouldShowEndScreen(99.5, 100), true);
  assert.equal(player.shouldShowEndScreen(0, 100), false);
});

await test("resume: bookmark wins, near-end restarts, mid-video resumes", () => {
  assert.equal(player.resumeStartSeconds({ resumeSeconds: 120, durationSeconds: 600 }), 120);
  assert.equal(player.resumeStartSeconds({ resumeSeconds: 120, durationSeconds: 600, explicitSeekSeconds: 45 }), 45);
  assert.equal(player.resumeStartSeconds({ resumeSeconds: 599.8, durationSeconds: 600 }), 0);
  assert.equal(player.resumeStartSeconds({ resumeSeconds: 580, durationSeconds: 600 }), 0);
  assert.equal(player.resumeStartSeconds({ resumeSeconds: 3, durationSeconds: 600 }), 0);
  assert.equal(player.resumeStartSeconds({}), 0);
});

await test("locking: sequential, drip, free preview and coming soon", () => {
  const lessons = [
    { id: "a", is_locked: false },
    { id: "b", is_locked: true },
    { id: "c", is_locked: true, is_free_preview: true },
    { id: "d", drip_days: 7 },
    { id: "e", is_coming_soon: true, is_locked: true },
  ];
  const enrolledAt = new Date(Date.now() - 86_400_000).toISOString();
  assert.deepEqual(
    [...computeLockedLessonIds(lessons, new Set(), enrolledAt)].sort(),
    ["b", "d"],
  );
  assert.deepEqual(
    [...computeLockedLessonIds(lessons, new Set(["a"]), enrolledAt)].sort(),
    ["d"],
  );
});

await test("continuity snapshot never stores a YouTube URL", () => {
  const snapshot = buildContinuitySnapshot({
    courseId: "c1",
    courseTitle: "Course",
    modules: [
      {
        id: "m1",
        title: "Module",
        position: 1,
        lessons: [
          { id: "l1", title: "YT", position: 1, content_url: "https://youtu.be/dQw4w9WgXcQ", lesson_type: "video" },
          { id: "l2", title: "File", position: 2, content_url: "https://cdn.example.com/a.mp4", lesson_type: "video" },
        ],
      },
    ],
  });
  const [yt, file] = snapshot.modules[0].lessons;
  assert.equal(yt.videoUrl, null);
  assert.equal(file.videoUrl, "https://cdn.example.com/a.mp4");
  assert.equal(JSON.stringify(snapshot).includes("dQw4w9WgXcQ"), false);
});

await test("player component wiring contracts", async () => {
  const component = await read("components/student/youtube-lesson-player.tsx");
  // Lazy, authenticated id fetch on play; thumbnail via lesson-id proxy.
  assert.match(component, /\/api\/student\/lessons\/\$\{lessonId\}\/video/);
  assert.match(component, /\/api\/student\/lessons\/\$\{lessonId\}\/thumbnail/);
  assert.match(component, /\/api\/student\/lessons\/\$\{lessonId\}\/progress/);
  // nocookie host + spec playerVars.
  assert.match(component, /host: YOUTUBE_NOCOOKIE_HOST/);
  assert.match(component, /youtubePlayerVars\(window\.location\.origin\)/);
  // Transparent click layer, tap/double-tap, blocked context menu/long-press.
  assert.match(component, /Transparent click layer/);
  assert.match(component, /doubleTapAction/);
  assert.match(component, /onContextMenu=\{\(event\) => event\.preventDefault\(\)\}/);
  assert.match(component, /-webkit-touch-callout:none/);
  assert.match(component, /select-none/);
  // Cover, pause and end screens with countdown actions.
  assert.match(component, /Play lesson:/);
  assert.match(component, /Paused at/);
  assert.match(component, /Watch again/);
  assert.match(component, /Cancel/);
  assert.match(component, /Starting in \{countdown\}/);
  // Controls: buffered progress, volume, speed, captions, fullscreen.
  assert.match(component, /bufferedPct/);
  assert.match(component, /aria-label="Volume"/);
  assert.match(component, /PLAYER_SPEEDS\.map/);
  assert.match(component, /captionsAvailable/);
  assert.match(component, /requestFullscreen/);
  assert.match(component, /isIPhoneLike/);
  // Keyboard + 10s resume saves + 16:9 no-crop surface.
  assert.match(component, /ArrowLeft/);
  assert.match(component, /ArrowRight/);
  assert.match(component, /key === "f"/);
  assert.match(component, /key === "m"/);
  assert.match(component, /RESUME_SAVE_INTERVAL_MS/);
  assert.match(component, /aspect-video/);
  assert.doesNotMatch(component, /scale-\[|object-cover.*iframe/);
});

await test("lesson page strips ids and lesson player has no raw YouTube iframe", async () => {
  const page = await read("app/(student)/lessons/[id]/page.tsx");
  assert.match(page, /stripLessonVideoSecrets\(lesson\)/);
  assert.match(page, /isYoutubeLesson=\{lessonIsYoutube\}/);
  assert.match(page, /modules=\{safeModules\}/);
  const lessonPlayer = await read("components/student/lesson-player.tsx");
  assert.match(lessonPlayer, /YoutubeLessonPlayer/);
  assert.doesNotMatch(lessonPlayer, /youtubeLessonEmbedUrl/);
  assert.doesNotMatch(lessonPlayer, /youtube-nocookie\.com\/embed/);
});

await test("video, progress and thumbnail endpoints are enrolment-gated", async () => {
  for (const route of ["video", "progress", "thumbnail"]) {
    const source = await read(`app/api/student/lessons/[lessonId]/${route}/route.ts`);
    assert.match(source, /resolveYoutubeLessonAccess\(params\.lessonId\)/, route);
    assert.match(source, /force-dynamic/, route);
  }
  const access = await read("lib/student-video-access.ts");
  assert.match(access, /from\("enrollments"\)/);
  assert.match(access, /You are not enrolled in this course/);
  assert.match(access, /computeLockedLessonIds/);
  assert.match(access, /status: 401/);
  const progress = await read("lib/lesson-watch-progress.ts");
  assert.match(progress, /isCompleteAt/);
  assert.match(progress, /position_seconds/);
  const migration = await read("db/migrations/0073_lesson_watch_position.sql");
  assert.match(migration, /add column if not exists position_seconds/);
});

await test("lesson lists keep tick and length", async () => {
  for (const file of [
    "components/student/lesson-outline.tsx",
    "components/student/course-curriculum-list.tsx",
  ]) {
    const source = await read(file);
    assert.match(source, /CheckCircle2/, file);
    assert.match(source, /formatLessonDuration\(lesson\.duration_seconds\)/, file);
  }
});

console.log(`\n${passed} youtube lesson player tests passed`);
if (process.exitCode) process.exit(process.exitCode);
