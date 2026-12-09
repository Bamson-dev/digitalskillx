import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const vercel = JSON.parse(readFileSync(resolve(root, "vercel.json"), "utf8")).crons;
const plan = JSON.parse(readFileSync(resolve(root, "ops/coolify-cron-tasks.json"), "utf8"));

const key = (c) => c.path + " @ " + c.schedule;
// Parity rule: every vercel.json cron is covered exactly once by the plan.
// The plan may additionally contain Coolify-only tasks that are intentionally
// absent from vercel.json; the only permitted one is the sub-daily Paystack
// backfill (Vercel Hobby rejects crons that run more than once a day).
const COOLIFY_ONLY_TASK = "paystack-external-backfill-every15min";
const vercelKeys = vercel.map(key).sort();
const planKeys = plan.tasks.map(key);
for (const k of vercelKeys) {
  assert.equal(planKeys.filter((pk) => pk === k).length, 1, "plan must cover every vercel.json cron exactly once: " + k);
}
const planOnlyTasks = plan.tasks.filter((t) => !vercelKeys.includes(key(t)));
assert.deepEqual(planOnlyTasks.map((t) => t.name), [COOLIFY_ONLY_TASK], "the only plan task not derived from vercel.json must be the Coolify-only backfill");
assert.equal(planOnlyTasks[0].schedule, "*/15 * * * *", "Coolify-only backfill keeps its 15-minute schedule");
assert.equal(planOnlyTasks[0].path, "/api/cron/paystack-external-backfill", "Coolify-only backfill path");
assert.equal(new Set(plan.tasks.map((t) => t.name)).size, plan.tasks.length, "task names must be unique");
for (const t of plan.tasks) {
  assert.match(t.schedule, /^\S+ \S+ \S+ \S+ \S+$/, "five-field cron for " + t.name);
  assert.ok(t.path.startsWith("/api/cron/"), "cron path for " + t.name);
  assert.ok(["existing_in_coolify", "missing_in_coolify_do_not_enable_until_vercel_crons_are_off"].includes(t.status), "status for " + t.name);
}
const missing = plan.tasks.filter((t) => t.status.startsWith("missing"));
assert.equal(missing.length, 14, "14 runs are missing in Coolify");
assert.equal(missing.filter((t) => t.path.endsWith("webinar-follow-up")).length, 10);
assert.equal(missing.filter((t) => t.path.endsWith("content-factory")).length, 4);
assert.ok(plan.command_template.includes("$CRON_SECRET") && !/Bearer [A-Za-z0-9]{16,}/.test(plan.command_template), "no literal secret");
assert.equal(plan.required_manual_tasks, undefined, "payment recovery must not require a manual Coolify cron task");
assert.match(plan.description, /inside the application container/);
console.log("coolify cron plan checks passed");
