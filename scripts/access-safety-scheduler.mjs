#!/usr/bin/env node
/**
 * In-container access safety scheduler.
 *
 * Every five minutes it calls the Paystack external backfill cron endpoint
 * with a 48-hour window, so a buyer whose webhook was missed (outage,
 * connectivity blip, container restart) is enrolled and emailed access
 * within minutes instead of waiting for a manual check. Once a night, in
 * the first slot at or after 02:00 Africa/Lagos, the same endpoint is
 * called with a 30-day window to catch anything older that slipped past
 * the 48-hour net; if that nightly run fails or the container was down at
 * 02:00, it is retried on later slots until 06:00 Lagos.
 *
 * The endpoint also reports webhook silence (successful Paystack payments
 * in the last six hours but no webhook-fulfilled transaction in that
 * period); this scheduler logs it loudly and the endpoint emails the owner
 * (rate-limited there). Zero sales is never silence.
 *
 * PostgreSQL advisory locks prevent duplicate slot execution across
 * replicas and prevent overlapping cycles when a previous run is slow.
 * Modelled on scripts/purchase-email-scheduler.mjs (own lock classes).
 */

import pg from "pg";

const INTERVAL_MS = 5 * 60 * 1000;
const SLOT_LOCK_CLASS = 7_265_106;
const RUN_LOCK_CLASS = 7_265_107;
const LOCK_ID = 1;
const PORT = Number(process.env.PORT || 3000);
const CRON_SECRET = process.env.CRON_SECRET?.trim();
const DATABASE_URL = process.env.DATABASE_URL?.trim();
const stop = { requested: false };
let activeController;
// Lagos calendar date (YYYY-MM-DD) whose nightly 30-day run last succeeded.
let nightlyDoneFor = null;

function log(message) {
  console.log("[digitalskillx] access-safety scheduler: " + message);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

async function waitForLocalApp() {
  const url = "http://127.0.0.1:" + PORT + "/api/health";
  const deadline = Date.now() + 180_000;
  while (!stop.requested && Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5_000), cache: "no-store" });
      if (response.ok) return true;
    } catch {
      // The Next.js process may still be starting.
    }
    await sleep(2_000);
  }
  return false;
}

async function waitUntilNextSlot() {
  const nextSlot = (Math.floor(Date.now() / INTERVAL_MS) + 1) * INTERVAL_MS;
  while (!stop.requested && Date.now() < nextSlot) await sleep(500);
}

/** Current Africa/Lagos calendar date and hour, independent of container TZ. */
function lagosNow() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const value = (type) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    date: value("year") + "-" + value("month") + "-" + value("day"),
    hour: Number(value("hour")),
  };
}

/**
 * The nightly 30-day run replaces the regular 48-hour run for one slot:
 * the first slot at or after 02:00 Lagos that has not yet succeeded today,
 * with retries allowed until 06:00 Lagos.
 */
function planRun() {
  const { date, hour } = lagosNow();
  if (hour >= 2 && hour < 6 && nightlyDoneFor !== date) {
    return { window: "30d", limit: 20, nightlyDate: date };
  }
  return { window: "48h", limit: 8, nightlyDate: null };
}

async function runSlot(slot) {
  const client = new pg.Client({
    connectionString: DATABASE_URL,
    connectionTimeoutMillis: 10_000,
    query_timeout: 10_000,
  });
  let slotLocked = false;
  let runLocked = false;
  try {
    await client.connect();
    const slotResult = await client.query(
      "select pg_try_advisory_lock($1::integer, $2::integer) as locked",
      [SLOT_LOCK_CLASS, slot],
    );
    slotLocked = slotResult.rows[0]?.locked === true;
    if (!slotLocked) {
      log("this five-minute slot was already claimed by another application replica");
      return;
    }

    const runResult = await client.query(
      "select pg_try_advisory_lock($1::integer, $2::integer) as locked",
      [RUN_LOCK_CLASS, LOCK_ID],
    );
    runLocked = runResult.rows[0]?.locked === true;
    if (!runLocked) {
      log("a previous access safety cycle is still running; this slot was skipped");
      return;
    }

    const plan = planRun();
    activeController = new AbortController();
    const timeout = setTimeout(() => activeController?.abort(), 240_000);
    try {
      const url =
        "http://127.0.0.1:" + PORT +
        "/api/cron/paystack-external-backfill?window=" + plan.window +
        "&limit=" + plan.limit;
      const response = await fetch(url, {
        method: "GET",
        headers: { Authorization: "Bearer " + CRON_SECRET },
        cache: "no-store",
        signal: activeController.signal,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) {
        throw new Error(
          "backfill endpoint did not complete successfully (HTTP " + response.status + ")",
        );
      }
      if (plan.nightlyDate) nightlyDoneFor = plan.nightlyDate;
      const silence = payload.webhookSilence ?? {};
      log(
        "cycle completed; window=" + plan.window +
          ", scanned=" + Number(payload.scanned ?? 0) +
          ", matched=" + Number(payload.matchedAmount ?? 0) +
          ", newly_fulfilled=" + Number(payload.newlyFulfilled ?? 0) +
          ", auto_fixed=" + Number(payload.autoFixed ?? 0) +
          ", failed=" + Number(payload.failed ?? 0) +
          ", webhook_silent=" + (silence.silent === true) +
          ", last_webhook_at=" + (silence.lastWebhookAt ?? "none"),
      );
      if (silence.silent === true) {
        log(
          "ALERT webhook silence: Paystack payments in the last 6h=" +
            Number(silence.matchedLast6h ?? 0) +
            " but no webhook-fulfilled transaction in that period; " +
            "backfill is covering access, check the Paystack webhook endpoint",
        );
      }
    } finally {
      clearTimeout(timeout);
      activeController = undefined;
    }
  } catch (error) {
    log("cycle failed: " + (error instanceof Error ? error.message : "unknown error"));
  } finally {
    // Keep the slot lock until the interval ends. This stops a second replica
    // from taking the same slot after the first replica has already finished.
    const releaseAt = (slot + 1) * INTERVAL_MS + 1_000;
    while (slotLocked && !stop.requested && Date.now() < releaseAt) await sleep(500);

    if (runLocked) {
      await client.query(
        "select pg_advisory_unlock($1::integer, $2::integer)",
        [RUN_LOCK_CLASS, LOCK_ID],
      ).catch(() => undefined);
    }
    if (slotLocked) {
      await client.query(
        "select pg_advisory_unlock($1::integer, $2::integer)",
        [SLOT_LOCK_CLASS, slot],
      ).catch(() => undefined);
    }
    await client.end().catch(() => undefined);
  }
}

async function main() {
  if (!DATABASE_URL || !CRON_SECRET) {
    log("not started because required runtime configuration is missing");
    return;
  }

  if (!(await waitForLocalApp())) {
    log("local application health check did not pass; scheduler is stopping");
    return;
  }

  log("active; running every five minutes (48h window), nightly 02:00 Lagos (30d window)");
  while (!stop.requested) {
    await waitUntilNextSlot();
    if (stop.requested) break;
    const slot = Math.floor(Date.now() / INTERVAL_MS);
    await runSlot(slot);
  }
}

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.once(signal, () => {
    stop.requested = true;
    activeController?.abort();
  });
}

main().catch((error) => {
  log("stopped after an unexpected error: " + (error instanceof Error ? error.message : "unknown error"));
  process.exitCode = 1;
});
