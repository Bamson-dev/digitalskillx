#!/usr/bin/env node
/**
 * Welcome offer + promo daily-cap certification, offline.
 * Imports the real lib/grow/core helpers (the previous version
 * reimplemented the cap inline and tested nothing shipped), plus
 * wiring contracts for the dedupe/cap/gate fixes.
 * Run: npm run test:grow
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFile(join(root, rel), "utf8");

const {
  promoDailyCap,
  promoCapForToday,
  lagosDayKey,
  lagosDayStart,
  welcomeStep,
  welcomeHiddenUntil,
  isNewStudent,
  PROMO_BASE_DAILY_CAP,
} = await import("@/lib/grow/core");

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

await test("cap ramps +50%/day only on healthy rates", () => {
  assert.equal(PROMO_BASE_DAILY_CAP, 300);
  assert.equal(promoDailyCap(300, 0, 0), 450);
  assert.equal(promoDailyCap(450, 0.019, 0.0009), 675);
  assert.equal(promoDailyCap(675, 0.01, 0), 1012);
});

await test("cap holds at 300 on breached or unknown rates", () => {
  assert.equal(promoDailyCap(675, 0.02, 0), 300, "bounce at 2% holds");
  assert.equal(promoDailyCap(675, 0.03, 0), 300);
  assert.equal(promoDailyCap(675, 0, 0.001), 300, "complaints at 0.1% hold");
  assert.equal(promoDailyCap(675, null, null), 300, "unknown feed holds");
  assert.equal(promoDailyCap(675, Number.NaN, 0), 300);
});

await test("stored cap advances once per Lagos day, one step max", () => {
  const healthy = { bounceRate: 0, complaintRate: 0 };
  assert.deepEqual(
    promoCapForToday({ storedCap: 300, storedDay: null, todayKey: "2026-12-27", ...healthy }),
    { cap: 300, advance: true },
    "first day starts at base",
  );
  assert.deepEqual(
    promoCapForToday({ storedCap: 450, storedDay: "2026-12-27", todayKey: "2026-12-27", ...healthy }),
    { cap: 450, advance: false },
    "same day: all 6-hourly runs share the stored cap",
  );
  assert.deepEqual(
    promoCapForToday({ storedCap: 450, storedDay: "2026-12-20", todayKey: "2026-12-27", ...healthy }),
    { cap: 675, advance: true },
    "missed days still advance a single +50% step",
  );
  assert.deepEqual(
    promoCapForToday({
      storedCap: 675,
      storedDay: "2026-12-26",
      todayKey: "2026-12-27",
      bounceRate: 0.05,
      complaintRate: 0,
    }),
    { cap: 300, advance: true },
    "unhealthy day resets to base",
  );
});

await test("Lagos day key/start", () => {
  // 23:30 UTC = 00:30 next day in Lagos (UTC+1).
  assert.equal(lagosDayKey(new Date("2026-12-27T23:30:00Z")), "2026-12-28");
  assert.equal(lagosDayKey(new Date("2026-12-27T22:30:00Z")), "2026-12-27");
  assert.equal(lagosDayStart("2026-12-28").toISOString(), "2026-12-27T23:00:00.000Z");
});

await test("welcome step + dismissal window + new-student gate", () => {
  assert.equal(welcomeStep(2.9), 0);
  assert.equal(welcomeStep(3), 1);
  assert.equal(welcomeStep(6), 2);
  const now = new Date("2026-12-27T12:00:00Z");
  assert.equal(welcomeHiddenUntil(now), "2027-01-03T12:00:00.000Z");
  assert.equal(isNewStudent("2026-12-20T12:00:00Z", now), true);
  assert.equal(isNewStudent("2026-12-13T12:00:00Z", now), true, "day 14 still new");
  assert.equal(isNewStudent("2026-12-01T12:00:00Z", now), false, "older students excluded");
  assert.equal(isNewStudent(null, now), false);
  assert.equal(isNewStudent("not-a-date", now), false);
});

await test("migration 0076 extends the trigger constraint + cap/dismissal state", async () => {
  const sql = await read("db/migrations/0076_welcome_cap_dedupe.sql");
  assert.match(sql, /'welcome_day3_store'/);
  assert.match(sql, /'welcome_day6_offer'/);
  assert.match(sql, /funnel_email_log_trigger_type_check/);
  assert.match(sql, /provider_message_id/);
  assert.match(sql, /promo_daily_cap integer not null default 300/);
  assert.match(sql, /promo_cap_day date/);
  assert.match(sql, /create table if not exists public\.funnel_welcome_dismissals/);
});

await test("cron no longer hardcodes 300/run; engine enforces the daily cap", async () => {
  const cron = await read("app/api/cron/funnel-emails/route.ts");
  assert.doesNotMatch(cron, /runFunnelEmails\(admin, ?new Date\(\), ?300\)/);
  const server = await read("lib/funnel/server.ts");
  assert.match(server, /resolvePromoDailyCap\(admin, now\)/);
  assert.match(server, /remainingToday/);
  assert.match(server, /promoCapForToday\(/);
  assert.match(server, /email_suppressions/);
});

await test("dedupe row is claimed before send and log errors surface", async () => {
  const server = await read("lib/funnel/server.ts");
  const claimAt = server.indexOf("const claimed = await claimLog({");
  const sendAt = server.indexOf("const result = await sendEmail({");
  assert.ok(claimAt > 0 && sendAt > claimAt, "claim insert precedes sendEmail");
  assert.match(server, /logErrors \+= 1/);
  assert.doesNotMatch(server, /funnel_email_log"\)\.insert\(\{[\s\S]{0,400}?\}\)\s*;\s*\} catch \{\}/);
});

await test("welcome card: new students only, server dismissal, no localStorage", async () => {
  const card = await read("components/funnel/welcome-offer.tsx");
  assert.doesNotMatch(card, /localStorage\.(getItem|setItem)/);
  assert.match(card, /\/api\/funnel\/welcome-dismiss/);
  const dashboard = await read("app/(student)/dashboard/page.tsx");
  assert.match(dashboard, /isNewStudent\(profile\.created_at\)/);
  assert.match(dashboard, /isWelcomeCardHidden/);
});

await test("one-click ON is gated on the test-mode-passed flag, count exposed", async () => {
  const server = await read("lib/funnel/server.ts");
  assert.match(server, /FUNNEL_ONE_CLICK_TEST_MODE_PASSED/);
  assert.match(server, /if \(enabled && !oneClickTestModePassed\(\)\)/);
  assert.match(server, /countSavedAuthorizations/);
  const route = await read("app/api/admin/funnel/route.ts");
  assert.match(route, /status: 403/);
  assert.match(route, /savedAuthorizations/);
  assert.doesNotMatch(route, /authorization_code/);
});

console.log(`grow PASS (${passed} tests)`);
if (process.exitCode) process.exit(process.exitCode);
