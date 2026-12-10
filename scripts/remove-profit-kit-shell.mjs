#!/usr/bin/env node
/**
 * One-off: remove the empty shell module from the AI Ads Profit Kit course.
 *
 * Context (2026-12-10): the course was first created as a shell (one module
 * titled "AI Ads Profit Kit" with 7 empty text lessons), then restructured
 * into 8 real modules below it. The admin UI delete is blocked by a native
 * confirm dialog in automation, so the owner authorised this code route with
 * a hard condition: confirm the shell has no lesson content, no files, no
 * student progress and no enrolment tied to it, and touch nothing else.
 *
 * Dry-run (DEFAULT): read-only. Prints the course, every module in order
 * with lesson counts, identifies the shell module, and runs every safety
 * check. Deletes nothing. Exits non-zero if any check fails or the shell
 * cannot be identified unambiguously.
 *
 * --execute: re-runs all checks inside ONE transaction, then deletes only
 * the shell module's lessons and the module row, prints the after state and
 * commits. Any failed check rolls back and deletes nothing. No emails, no
 * enrolment changes, no other tables touched. (Enrolments are course-level
 * in this schema; there is no module-level enrolment to affect.)
 *
 * --self-test: offline fixture tests of the identification/verification
 * logic. No database needed.
 *
 * Rollback: the dry-run output prints every shell row (module + lessons).
 * The lessons are empty shells; recreating them from the printed titles and
 * positions restores the prior state.
 *
 * Requires DATABASE_URL (same env as the app). No secrets are printed.
 *
 * Usage (production, inside the app container, workdir /app):
 *   node scripts/remove-profit-kit-shell.mjs            # dry run
 *   node scripts/remove-profit-kit-shell.mjs --execute  # delete shell only
 */
import { pathToFileURL } from "node:url";

export const COURSE_ID = "cfc7540d-abe2-4025-aed5-7b8df65942e0";
export const SHELL_MODULE_TITLE = "AI Ads Profit Kit";
export const SHELL_LESSON_TITLES = [
  "Ad Cost Cutter",
  "AI Video Prompt Pack",
  "Buyer Targeting Sheet",
  "Ad Image and Thumbnail Maker",
  "Setup Guide",
  "Naija Ad Swipe File",
  "Personal Video Training (Coming Soon)",
];
export const EXPECTED_NEW_MODULE_TITLES = [
  "Start here",
  "The Ad Cost Cutter",
  "The AI Video Prompt Pack",
  "The Buyer Targeting Sheet",
  "The Ad Image and Thumbnail Maker",
  "The Setup Guide",
  "Bonus: The Naija Ad Swipe File",
  "My video training",
];

const isBlank = (v) => v == null || String(v).trim() === "";

/**
 * Pure identification + verification. `modules` is every module of the
 * course ordered by position, created_at; `lessonsByModule` maps module id
 * to its lessons ordered by position; `refCounts` holds reference counts
 * for the shell lessons/module. Returns { ok, errors, shell }.
 */
export function identifyAndVerify(modules, lessonsByModule, refCounts) {
  const errors = [];

  if (modules.length !== EXPECTED_NEW_MODULE_TITLES.length + 1) {
    errors.push(
      `expected ${EXPECTED_NEW_MODULE_TITLES.length + 1} modules (8 new + 1 shell), found ${modules.length}`,
    );
  }

  const shells = modules.filter((m) => m.title === SHELL_MODULE_TITLE);
  if (shells.length !== 1) {
    errors.push(
      `expected exactly 1 module titled "${SHELL_MODULE_TITLE}", found ${shells.length}`,
    );
    return { ok: false, errors, shell: null };
  }
  const shell = shells[0];

  const newTitles = modules.filter((m) => m.id !== shell.id).map((m) => m.title);
  if (JSON.stringify(newTitles) !== JSON.stringify(EXPECTED_NEW_MODULE_TITLES)) {
    errors.push(
      `non-shell modules do not match the expected 8 in order: ${JSON.stringify(newTitles)}`,
    );
  }

  // The shell was created before every new module and sits above them.
  for (const m of modules) {
    if (m.id === shell.id) continue;
    if (new Date(shell.created_at) >= new Date(m.created_at)) {
      errors.push(`shell module is not older than module "${m.title}" — identification unsafe`);
    }
    if (shell.position > m.position) {
      errors.push(`shell module position ${shell.position} is below "${m.title}" (${m.position})`);
    }
  }

  const lessons = lessonsByModule[shell.id] ?? [];
  const titles = lessons.map((l) => l.title);
  if (JSON.stringify(titles) !== JSON.stringify(SHELL_LESSON_TITLES)) {
    errors.push(
      `shell lesson titles differ from the expected 7 empty shells: ${JSON.stringify(titles)}`,
    );
  }
  for (const l of lessons) {
    if (!isBlank(l.content_text)) errors.push(`lesson "${l.title}" has text content`);
    if (!isBlank(l.description)) errors.push(`lesson "${l.title}" has a description`);
    if (!isBlank(l.content_url)) errors.push(`lesson "${l.title}" has a content URL`);
    if (!isBlank(l.youtube_video_id)) errors.push(`lesson "${l.title}" has a video id`);
    if (l.duration_seconds != null && l.duration_seconds !== 0) {
      errors.push(`lesson "${l.title}" has a duration`);
    }
  }

  for (const [table, n] of Object.entries(refCounts)) {
    if (n !== 0) errors.push(`${table} has ${n} row(s) referencing the shell — refusing`);
  }

  return { ok: errors.length === 0, errors, shell };
}

async function loadState(client, { forUpdate = false } = {}) {
  const { rows: courses } = await client.query(
    "select id, title, visibility, enrollment_type, is_coming_soon from courses where id = $1",
    [COURSE_ID],
  );
  if (courses.length !== 1) throw new Error(`course ${COURSE_ID} not found`);
  const { rows: modules } = await client.query(
    `select id, title, position, created_at from modules
      where course_id = $1 order by position, created_at ${forUpdate ? "for update" : ""}`,
    [COURSE_ID],
  );
  const { rows: lessons } = await client.query(
    `select l.id, l.module_id, l.title, l.description, l.lesson_type,
            l.content_url, l.content_text, l.youtube_video_id,
            l.duration_seconds, l.position, l.created_at
       from lessons l join modules m on m.id = l.module_id
      where m.course_id = $1 order by l.position, l.created_at`,
    [COURSE_ID],
  );
  const lessonsByModule = {};
  for (const l of lessons) (lessonsByModule[l.module_id] ??= []).push(l);

  const shell = modules.find((m) => m.title === SHELL_MODULE_TITLE);
  const shellLessonIds = shell ? (lessonsByModule[shell.id] ?? []).map((l) => l.id) : [];
  const refCounts = {};
  const count = async (label, sql, params) => {
    const { rows } = await client.query(sql, params);
    refCounts[label] = rows[0].n;
  };
  if (shell) {
    await count("resources (files)", "select count(*)::int n from resources where lesson_id = any($1)", [shellLessonIds]);
    await count("lesson_progress", "select count(*)::int n from lesson_progress where lesson_id = any($1)", [shellLessonIds]);
    await count("student_notes", "select count(*)::int n from student_notes where lesson_id = any($1)", [shellLessonIds]);
    await count("bookmarks", "select count(*)::int n from bookmarks where lesson_id = any($1)", [shellLessonIds]);
    await count("quizzes", "select count(*)::int n from quizzes where lesson_id = any($1) or module_id = $2", [shellLessonIds, shell.id]);
    await count("assignments", "select count(*)::int n from assignments where module_id = $1", [shell.id]);
  }
  const { rows: enrol } = await client.query(
    "select count(*)::int n from enrollments where course_id = $1",
    [COURSE_ID],
  );
  return { course: courses[0], modules, lessonsByModule, refCounts, enrolments: enrol[0].n };
}

function printState(label, state) {
  const { course, modules, lessonsByModule, refCounts, enrolments } = state;
  console.log(`\n=== ${label} ===`);
  console.log(
    `Course: ${course.title} (${course.id}) visibility=${course.visibility} ` +
      `enrollment=${course.enrollment_type} coming_soon=${course.is_coming_soon}`,
  );
  console.log(`Course enrolments (course-level, untouched): ${enrolments}`);
  modules.forEach((m, i) => {
    const ls = lessonsByModule[m.id] ?? [];
    console.log(`  ${i + 1}. [pos ${m.position}] "${m.title}" (${m.id}) — ${ls.length} lesson(s)`);
    for (const l of ls) console.log(`       - [pos ${l.position}] "${l.title}" (${l.id})`);
  });
  for (const [table, n] of Object.entries(refCounts)) {
    console.log(`  references: ${table} = ${n}`);
  }
}

async function main() {
  const execute = process.argv.includes("--execute");
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error("[remove-profit-kit-shell] DATABASE_URL is not set");
    process.exit(1);
  }
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    if (!execute) {
      const state = await loadState(client);
      printState("DRY RUN — nothing deleted", state);
      const { ok, errors, shell } = identifyAndVerify(state.modules, state.lessonsByModule, state.refCounts);
      if (!ok) {
        console.error("\nCHECKS FAILED — would delete nothing:");
        for (const e of errors) console.error(`  - ${e}`);
        process.exit(2);
      }
      console.log(
        `\nAll checks pass. Shell module "${shell.title}" (${shell.id}) with ` +
          `${SHELL_LESSON_TITLES.length} empty lessons, no files, no progress, no references.`,
      );
      console.log("Re-run with --execute to delete only that module and its lessons.");
      return;
    }

    await client.query("begin");
    try {
      const state = await loadState(client, { forUpdate: true });
      printState("BEFORE (inside transaction)", state);
      const { ok, errors, shell } = identifyAndVerify(state.modules, state.lessonsByModule, state.refCounts);
      if (!ok) {
        await client.query("rollback");
        console.error("\nCHECKS FAILED — rolled back, nothing deleted:");
        for (const e of errors) console.error(`  - ${e}`);
        process.exit(2);
      }
      const delLessons = await client.query("delete from lessons where module_id = $1", [shell.id]);
      const delModule = await client.query("delete from modules where id = $1 and course_id = $2", [
        shell.id,
        COURSE_ID,
      ]);
      if (delLessons.rowCount !== SHELL_LESSON_TITLES.length || delModule.rowCount !== 1) {
        await client.query("rollback");
        console.error(
          `\nUnexpected delete counts (lessons=${delLessons.rowCount}, module=${delModule.rowCount}) — rolled back.`,
        );
        process.exit(2);
      }
      const after = await loadState(client);
      printState("AFTER (inside transaction)", after);
      const remaining = after.modules.map((m) => m.title);
      if (JSON.stringify(remaining) !== JSON.stringify(EXPECTED_NEW_MODULE_TITLES)) {
        await client.query("rollback");
        console.error("\nRemaining modules are not the expected 8 — rolled back, nothing deleted.");
        process.exit(2);
      }
      await client.query("commit");
      console.log(
        `\nCommitted. Deleted shell module ${shell.id} and its ${delLessons.rowCount} empty lessons. ` +
          `Course now has exactly the 8 real modules. Enrolments untouched (${after.enrolments}).`,
      );
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  } finally {
    await client.end().catch(() => {});
  }
}

function selfTest() {
  const t0 = "2026-12-09T10:00:00Z";
  const t1 = "2026-12-10T12:30:00Z";
  const shell = { id: "shell", title: SHELL_MODULE_TITLE, position: 0, created_at: t0 };
  const news = EXPECTED_NEW_MODULE_TITLES.map((title, i) => ({
    id: `m${i}`,
    title,
    position: i + 1,
    created_at: t1,
  }));
  const emptyLessons = SHELL_LESSON_TITLES.map((title, i) => ({
    id: `l${i}`,
    module_id: "shell",
    title,
    description: null,
    content_text: null,
    content_url: null,
    youtube_video_id: null,
    duration_seconds: null,
    position: i,
  }));
  const zeroRefs = { resources: 0, lesson_progress: 0 };
  const cases = [
    ["happy path", [shell, ...news], { shell: emptyLessons }, zeroRefs, true],
    ["content present", [shell, ...news], { shell: emptyLessons.map((l, i) => (i === 0 ? { ...l, content_text: "hi" } : l)) }, zeroRefs, false],
    ["file attached", [shell, ...news], { shell: emptyLessons }, { resources: 1, lesson_progress: 0 }, false],
    ["progress exists", [shell, ...news], { shell: emptyLessons }, { resources: 0, lesson_progress: 2 }, false],
    ["lesson missing", [shell, ...news], { shell: emptyLessons.slice(0, 6) }, zeroRefs, false],
    ["two shells", [shell, { ...shell, id: "shell2" }, ...news.slice(0, 7)], { shell: emptyLessons }, zeroRefs, false],
    ["shell not oldest", [{ ...shell, created_at: t1 }, ...news], { shell: emptyLessons }, zeroRefs, false],
    ["new module missing", [shell, ...news.slice(0, 7)], { shell: emptyLessons }, zeroRefs, false],
  ];
  let failed = 0;
  for (const [name, modules, lbm, refs, want] of cases) {
    const { ok, errors } = identifyAndVerify(modules, lbm, refs);
    const pass = ok === want;
    if (!pass) failed++;
    console.log(`${pass ? "PASS" : "FAIL"} ${name} (ok=${ok}, want=${want})${errors.length ? " — " + errors[0] : ""}`);
  }
  if (failed) {
    console.error(`self-test: ${failed} case(s) failed`);
    process.exit(1);
  }
  console.log("self-test: all cases pass");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.includes("--self-test")) selfTest();
  else
    main().catch((err) => {
      console.error("[remove-profit-kit-shell] failed:", err.message);
      process.exit(1);
    });
}
