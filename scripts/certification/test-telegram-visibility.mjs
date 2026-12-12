#!/usr/bin/env node
/**
 * Telegram group visibility certification, offline.
 * Covers link resolution (course wins, platform fallback, toggle hides),
 * dashboard dedupe (one card for several linked courses), reminder rules,
 * click aggregation per course per day, email block present/absent, and
 * wiring contracts for placements, admin, tracking, and migration 0066.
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

const {
  resolveTelegramUrl,
  pickDashboardTelegram,
  shouldShowTelegramReminder,
  aggregateTelegramClicks,
  TELEGRAM_CARD_TITLE,
} = await import("@/lib/telegram-visibility");
const { paystackCourseAccessReadyEmail, courseEnrollmentEmail } = await import(
  "@/lib/email/system-templates"
);
const { studentWelcomeEmail } = await import("@/lib/email/student-welcome");

const BUYER = "https://t.me/+T9fIhfw3YGo4ZWI0";
const PLATFORM = "https://t.me/+platformfallback";

await test("course link wins over platform fallback", () => {
  assert.equal(
    resolveTelegramUrl({ courseUrl: BUYER, platformUrl: PLATFORM, enabled: true }),
    BUYER,
  );
});

await test("platform fallback when course link empty, hide when neither", () => {
  assert.equal(
    resolveTelegramUrl({ courseUrl: "  ", platformUrl: PLATFORM, enabled: true }),
    PLATFORM,
  );
  assert.equal(
    resolveTelegramUrl({ courseUrl: null, platformUrl: null, enabled: true }),
    null,
  );
});

await test("toggle off hides even with links present", () => {
  assert.equal(
    resolveTelegramUrl({ courseUrl: BUYER, platformUrl: PLATFORM, enabled: false }),
    null,
  );
});

await test("dashboard card once for several linked courses, first link wins", () => {
  const picked = pickDashboardTelegram(
    [
      { courseId: "agency", courseTitle: "Agency", telegramUrl: null },
      { courseId: "masterclass", courseTitle: "Masterclass", telegramUrl: BUYER },
      { courseId: "profit-kit", courseTitle: "Profit Kit", telegramUrl: BUYER },
    ],
    { enabled: true, platformUrl: null },
  );
  assert.equal(picked.courseId, "masterclass");
  assert.equal(picked.url, BUYER);
});

await test("dashboard hides with no enrolments, no links, or toggle off", () => {
  assert.equal(pickDashboardTelegram([], { enabled: true, platformUrl: PLATFORM }), null);
  assert.equal(
    pickDashboardTelegram([{ courseId: "agency", telegramUrl: null }], {
      enabled: true,
      platformUrl: null,
    }),
    null,
  );
  assert.equal(
    pickDashboardTelegram([{ courseId: "m", telegramUrl: BUYER }], {
      enabled: false,
      platformUrl: PLATFORM,
    }),
    null,
  );
});

await test("dashboard platform fallback attributed to first enrolled course", () => {
  const picked = pickDashboardTelegram(
    [{ courseId: "agency", courseTitle: "Agency", telegramUrl: null }],
    { enabled: true, platformUrl: PLATFORM },
  );
  assert.equal(picked.url, PLATFORM);
  assert.equal(picked.courseId, "agency");
});

await test("reminder only after first lesson, once, with link and toggle on", () => {
  const base = { enabled: true, url: BUYER, firstLessonCompleted: true, dismissed: false };
  assert.equal(shouldShowTelegramReminder(base), true);
  assert.equal(shouldShowTelegramReminder({ ...base, dismissed: true }), false);
  assert.equal(
    shouldShowTelegramReminder({ ...base, firstLessonCompleted: false }),
    false,
  );
  assert.equal(shouldShowTelegramReminder({ ...base, url: null }), false);
  assert.equal(shouldShowTelegramReminder({ ...base, enabled: false }), false);
});

await test("click totals aggregate per course per Lagos day", () => {
  const totals = aggregateTelegramClicks(
    [
      { course_id: "m", created_at: "2026-12-12T10:00:00Z" },
      { course_id: "m", created_at: "2026-12-12T22:30:00Z" }, // 23:30 Lagos, same day
      { course_id: "m", created_at: "2026-12-12T23:30:00Z" }, // 00:30 Lagos next day
      { course_id: null, created_at: "2026-12-12T10:00:00Z" },
    ],
    new Map([["m", "Masterclass"]]),
  );
  const m12 = totals.find((t) => t.courseId === "m" && t.day === "2026-12-12");
  const m13 = totals.find((t) => t.courseId === "m" && t.day === "2026-12-13");
  assert.equal(m12.clicks, 2);
  assert.equal(m12.courseTitle, "Masterclass");
  assert.equal(m13.clicks, 1);
  assert.equal(totals.find((t) => t.courseId === null).courseTitle, "Platform link");
});

const accessParams = {
  firstName: "Ada",
  courseTitle: "AI Ads Automation Masterclass",
  courseUrl: "https://www.digitalskillx.com/courses/x",
  loginUrl: "https://www.digitalskillx.com/login",
  isNewAccount: true,
  supportEmail: "support@digitalskillx.com",
};

await test("access email shows Telegram button under main CTA when link set", () => {
  const { html } = paystackCourseAccessReadyEmail({ ...accessParams, telegramUrl: BUYER });
  assert.ok(html.includes(BUYER));
  assert.ok(html.includes("Join on Telegram"));
  assert.ok(
    html.includes("Join the student Telegram group. Get help when you're stuck."),
  );
  assert.ok(html.indexOf("Start learning") < html.indexOf("Join on Telegram"));
  assert.ok(html.includes("#229ED9"));
});

await test("access email hides Telegram block with no link, intl variant too", () => {
  const ngn = paystackCourseAccessReadyEmail({ ...accessParams, telegramUrl: null });
  assert.ok(!ngn.html.includes("Join on Telegram"));
  const intl = paystackCourseAccessReadyEmail({
    ...accessParams,
    international: true,
    telegramUrl: BUYER,
  });
  assert.ok(intl.html.includes(BUYER));
});

await test("enrolment and welcome emails carry the button only with a link", () => {
  const enroll = courseEnrollmentEmail({
    firstName: "Ada",
    courseTitle: "Masterclass",
    courseUrl: "https://www.digitalskillx.com/courses/x",
    loginUrl: "https://www.digitalskillx.com/login",
    supportEmail: "support@digitalskillx.com",
    telegramUrl: BUYER,
  });
  assert.ok(enroll.html.includes(BUYER));
  const welcome = studentWelcomeEmail({
    firstName: "Ada",
    email: "ada@example.com",
    courseNames: ["Masterclass"],
    loginUrl: "https://www.digitalskillx.com/login",
    settingsUrl: "https://www.digitalskillx.com/settings",
    supportEmail: "support@digitalskillx.com",
    telegramUrl: BUYER,
  });
  assert.ok(welcome.html.includes(BUYER));
  assert.ok(
    welcome.html.indexOf("Log in to DigitalSkillX") <
      welcome.html.indexOf("Join on Telegram"),
  );
  const welcomeNoLink = studentWelcomeEmail({
    firstName: "Ada",
    email: "ada@example.com",
    courseNames: ["Masterclass"],
    loginUrl: "https://www.digitalskillx.com/login",
    settingsUrl: "https://www.digitalskillx.com/settings",
    supportEmail: "support@digitalskillx.com",
  });
  assert.ok(!welcomeNoLink.html.includes("Join on Telegram"));
});

await test("card copy exact, no em dashes in new copy", async () => {
  assert.equal(TELEGRAM_CARD_TITLE, "Join the student Telegram group");
  const component = await read("components/student/telegram-join.tsx");
  assert.ok(component.includes("min-h-[44px]"));
  assert.ok(component.includes("#229ED9"));
  assert.ok(component.includes('target="_blank"'));
  const lib = await read("lib/telegram-visibility.ts");
  assert.ok(!lib.includes("—"), "no em dash in telegram copy");
});

await test("placements wired: dashboard, course, lesson, first lesson, reminder", async () => {
  const dashboard = await read("app/(student)/dashboard/page.tsx");
  assert.ok(dashboard.includes("TelegramJoinCard"));
  assert.ok(dashboard.includes("getDashboardTelegram"));
  const course = await read("app/(student)/courses/[id]/page.tsx");
  assert.ok(course.includes('surface="course_page"'));
  const lesson = await read("app/(student)/lessons/[id]/page.tsx");
  assert.ok(lesson.includes("TelegramFirstLessonBlock"));
  assert.ok(lesson.includes("TelegramJoinReminder"));
  assert.ok(lesson.includes("isTelegramReminderDismissed"));
  const layout = await read("components/student/lesson-learning-layout.tsx");
  assert.ok(layout.includes('surface="lesson_sidebar"'));
  assert.ok(layout.includes('surface="lesson_mobile"'));
});

await test("admin toggle, fallback field, click totals, tracking endpoint", async () => {
  const forms = await read("components/admin/settings-forms.tsx");
  assert.ok(forms.includes("telegram_banners_enabled"));
  assert.ok(forms.includes("telegram_group_url"));
  assert.ok(forms.includes("Join button taps"));
  const actions = await read("app/(admin)/admin/(panel)/settings/actions.ts");
  assert.ok(actions.includes("saveTelegramSettings"));
  const click = await read("app/api/telegram-click/route.ts");
  assert.ok(click.includes("TELEGRAM_CLICK_EVENT"));
  assert.ok(click.includes("recordProductEvent"));
  const dismiss = await read("app/api/telegram-reminder/route.ts");
  assert.ok(dismiss.includes("dismissTelegramReminder"));
});

await test("migration 0066 additive with rollback", async () => {
  const sql = await read("db/migrations/0066_telegram_visibility.sql");
  assert.ok(sql.includes("add column if not exists telegram_group_url"));
  assert.ok(sql.includes("telegram_banners_enabled boolean not null default true"));
  assert.ok(sql.includes("create table if not exists public.student_prompt_dismissals"));
  assert.ok(!/drop table|drop column/i.test(sql));
  const down = await read("db/migrations/rollback/0066_telegram_visibility_down.sql");
  assert.ok(down.includes("student_prompt_dismissals"));
});

await test("recovery, receipt, payment emails untouched by telegram wiring", async () => {
  const triggers = await read("lib/system-email-triggers.ts");
  const receipt = triggers.slice(triggers.indexOf("sendPaymentReceiptEmail"));
  assert.ok(!receipt.slice(0, 2000).includes("telegramUrl"));
});

console.log(`\n${passed} telegram visibility tests passed`);
if (process.exitCode) process.exit(process.exitCode);
