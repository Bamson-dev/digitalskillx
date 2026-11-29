#!/usr/bin/env node
/**
 * Announcement blast sender regression — offline, mocked sendEmail.
 *
 * Guards the 2026-11-29 incident: the announcement action fired all sends at
 * once (Promise.allSettled), Resend rejected 52 of 62 with
 * rate_limit_exceeded, and the rejected sends were still counted as "sent"
 * because sendEmail returns { error } instead of throwing.
 *
 * Run: npm run test:announcement-blast
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ts = (rel) => pathToFileURL(join(root, rel)).href;
const src = (rel) => readFileSync(join(root, rel), "utf8");

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`PASS: ${label}`);
}

const {
  sendAnnouncementEmails,
  announcementIdempotencyKey,
  isRateLimitEmailError,
} = await import(ts("lib/announcements/send.ts"));

const recipients = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `student-${i + 1}`,
    email: `student${i + 1}@example.com`,
  }));

/** Virtual clock: sleep() records the delay and advances time instantly. */
function fakeClock() {
  const clock = { now: 0, sleeps: [] };
  const sleep = async (ms) => {
    clock.sleeps.push(ms);
    clock.now += ms;
  };
  return { clock, sleep };
}

const RATE_LIMIT_ERROR = {
  name: "rate_limit_exceeded",
  message: "Too many requests. You can only make 10 requests per second.",
  statusCode: 429,
};

/* (a) { error } results are NOT counted as sent — they land in failed. */
{
  const { sleep } = fakeClock();
  const send = async ({ to }) =>
    to === "student2@example.com" ? { messageId: "msg-2" } : { error: new Error("domain not verified") };
  const summary = await sendAnnouncementEmails(
    { recipients: recipients(4), subject: "S", html: "<p>x</p>", keySeed: "all" },
    { send, sleep },
  );
  assert.equal(summary.attempted, 4);
  assert.equal(summary.accepted, 1);
  assert.equal(summary.failed.length, 3);
  assert.equal(summary.skipped.length, 0);
  assert.ok(summary.failed.every((f) => f.error.includes("domain not verified")));
  assert.ok(summary.failed.every((f) => f.attempts === 1), "non-rate-limit errors must not retry");
  ok("provider { error } results are counted as failed, never as sent");
}

/* (b) Sends are paced: sequential, one sleep of paceMs between recipients. */
{
  const { clock, sleep } = fakeClock();
  const starts = [];
  const send = async () => {
    starts.push(clock.now);
    return { messageId: `msg-${starts.length}` };
  };
  const summary = await sendAnnouncementEmails(
    { recipients: recipients(5), subject: "S", html: "<p>x</p>", keySeed: "all" },
    { send, sleep, paceMs: 150 },
  );
  assert.equal(summary.accepted, 5);
  assert.equal(starts.length, 5);
  for (let i = 1; i < starts.length; i += 1) {
    assert.ok(starts[i] - starts[i - 1] >= 150, `send ${i + 1} started only ${starts[i] - starts[i - 1]}ms after the previous`);
  }
  assert.deepEqual(clock.sleeps, [150, 150, 150, 150]);
  ok("sends are paced ~150ms apart, never fired in one tick");
}

/* (c) A rate-limit rejection is retried with backoff and then accepted. */
{
  const { clock, sleep } = fakeClock();
  let calls = 0;
  const send = async () => {
    calls += 1;
    return calls <= 2 ? { error: RATE_LIMIT_ERROR } : { messageId: "msg-late" };
  };
  const summary = await sendAnnouncementEmails(
    { recipients: recipients(1), subject: "S", html: "<p>x</p>", keySeed: "all" },
    { send, sleep },
  );
  assert.equal(calls, 3);
  assert.equal(summary.accepted, 1);
  assert.equal(summary.failed.length, 0);
  assert.deepEqual(clock.sleeps, [1000, 2000], "backoff must be 1s then 2s");
  ok("rate-limit rejection retries with exponential backoff and counts the eventual accept");
}

/* (d) Persistent rate limiting exhausts attempts and lands in failed. */
{
  const { clock, sleep } = fakeClock();
  let calls = 0;
  const send = async () => {
    calls += 1;
    return { error: RATE_LIMIT_ERROR };
  };
  const summary = await sendAnnouncementEmails(
    { recipients: recipients(1), subject: "S", html: "<p>x</p>", keySeed: "all" },
    { send, sleep },
  );
  assert.equal(calls, 4, "1 initial attempt + 3 retries");
  assert.equal(summary.accepted, 0);
  assert.equal(summary.failed.length, 1);
  assert.equal(summary.failed[0].attempts, 4);
  assert.deepEqual(clock.sleeps, [1000, 2000, 4000]);
  ok("persistent rate limiting is reported as failed after 4 attempts, never dropped silently");
}

/* (e) { skipped } results land in the skipped bucket and are not retried. */
{
  const { sleep } = fakeClock();
  let calls = 0;
  const send = async () => {
    calls += 1;
    return { skipped: true, error: new Error("Skipped synthetic test recipient") };
  };
  const summary = await sendAnnouncementEmails(
    { recipients: recipients(2), subject: "S", html: "<p>x</p>", keySeed: "all" },
    { send, sleep },
  );
  assert.equal(calls, 2);
  assert.equal(summary.accepted, 0);
  assert.equal(summary.skipped.length, 2);
  assert.equal(summary.failed.length, 0);
  ok("skipped recipients are bucketed separately and not retried");
}

/* (f) Idempotency keys: stable per recipient+announcement, distinct per recipient, reused on retry. */
{
  const base = { keySeed: "courses:course-1", subject: "S", html: "<p>x</p>" };
  const k1 = announcementIdempotencyKey({ ...base, recipient: recipients(2)[0] });
  const k1Again = announcementIdempotencyKey({ ...base, recipient: recipients(2)[0] });
  const k2 = announcementIdempotencyKey({ ...base, recipient: recipients(2)[1] });
  assert.equal(k1, k1Again);
  assert.notEqual(k1, k2);
  assert.match(k1, /^announcement-[0-9a-f]{64}$/);

  const { sleep } = fakeClock();
  const keys = [];
  let calls = 0;
  const send = async ({ idempotencyKey }) => {
    keys.push(idempotencyKey);
    calls += 1;
    return calls === 1 ? { error: RATE_LIMIT_ERROR } : { messageId: "msg" };
  };
  await sendAnnouncementEmails(
    { recipients: recipients(1), subject: "S", html: "<p>x</p>", keySeed: "courses:course-1" },
    { send, sleep },
  );
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1], "a retry must reuse the same idempotency key");
  ok("idempotency keys are stable per recipient and reused across retries");
}

/* (g) A throwing send is contained: that recipient fails, the blast continues. */
{
  const { sleep } = fakeClock();
  const send = async ({ to }) => {
    if (to === "student1@example.com") throw new Error("network exploded");
    return { messageId: "msg-ok" };
  };
  const summary = await sendAnnouncementEmails(
    { recipients: recipients(2), subject: "S", html: "<p>x</p>", keySeed: "all" },
    { send, sleep },
  );
  assert.equal(summary.accepted, 1);
  assert.equal(summary.failed.length, 1);
  assert.ok(summary.failed[0].error.includes("network exploded"));
  ok("a throwing send fails one recipient without aborting the blast");
}

/* (h) Rate-limit detection covers Resend's shapes. */
{
  assert.ok(isRateLimitEmailError(RATE_LIMIT_ERROR));
  assert.ok(isRateLimitEmailError(new Error("429 Too Many Requests")));
  assert.ok(isRateLimitEmailError({ message: "rate_limit_exceeded" }));
  assert.ok(!isRateLimitEmailError(new Error("domain not verified")));
  ok("rate-limit detection matches Resend error shapes without false positives");
}

/* (i) Source guards: the action uses the paced helper, not a burst. */
{
  const actions = src("app/(admin)/admin/(panel)/announcements/actions.ts");
  assert.ok(!actions.includes("Promise.allSettled"), "announcement action must not burst sends");
  assert.match(actions, /sendAnnouncementEmails/);
  assert.match(actions, /emailsAccepted/);
  ok("announcement action delegates to the paced sender and audits accepted/failed/skipped");
}

console.log(`\n${passed} announcement-blast checks passed.`);
