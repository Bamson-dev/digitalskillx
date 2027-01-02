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
 *
 * Webhook health: every ten minutes, independently of the backfill cycle,
 * this scheduler probes the one Paystack webhook endpoint that now serves
 * both brands — the local DigitalSkillX GET /api/webhooks/paystack, its
 * public URL, and the LeadThur forward target
 * (LEADTHUR_PAYSTACK_WEBHOOK_URL, or LEADTHUR_HEALTH_URL when set). The
 * old router host backend.leadthur.com is gone (522), so if any leg is
 * down or forwarding is not configured, the owner is emailed at
 * Bamzonline01@gmail.com (on the transition to down, then at most every
 * six hours while it stays down, plus one recovery email). On staging
 * the probe only logs; it never emails.
 */

import pg from "pg";

const INTERVAL_MS = 5 * 60 * 1000;
const HEALTH_INTERVAL_MS = 10 * 60 * 1000;
const HEALTH_ALERT_REPEAT_MS = 6 * 60 * 60 * 1000;
const SLOT_LOCK_CLASS = 7_265_106;
const RUN_LOCK_CLASS = 7_265_107;
const HEALTH_LOCK_CLASS = 7_265_108;
const OWNER_ALERT_EMAIL = "Bamzonline01@gmail.com";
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
  // Hourly paid-but-no-access check: first slot each hour scans 30 days.
  if (new Date().getUTCMinutes() < 5) return { window: "30d", limit: 20, nightlyDate: null, hourly: true };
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

    // Buyer access requests first, so a Paystack problem never holds them up.
    try {
      const ar = await fetch("http://127.0.0.1:" + PORT + "/api/cron/access-requests", { headers: { Authorization: "Bearer " + CRON_SECRET }, cache: "no-store", signal: AbortSignal.timeout(60_000) });
      const ap = await ar.json().catch(() => null);
      if (ap?.ok !== true) throw new Error("HTTP " + ar.status);
      if (ap.released || ap.notified || ap.reminded) log("access requests; released=" + ap.released + ", notified=" + ap.notified + ", reminded=" + ap.reminded);
    } catch (e) { log("access requests cycle failed: " + (e instanceof Error ? e.message : "unknown")); }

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
      try {
        const br = await fetch("http://127.0.0.1:" + PORT + "/api/cron/bachs-backfill?window=" + plan.window, { headers: { Authorization: "Bearer " + CRON_SECRET }, cache: "no-store", signal: AbortSignal.timeout(120_000) });
        const bp = await br.json().catch(() => null);
        log("bachs cycle; window=" + plan.window + ", scanned=" + Number(bp?.scanned ?? 0) + ", fulfilled=" + Number(bp?.fulfilled ?? 0) + ", failed=" + Number(bp?.failed ?? 0) + ", refunds=" + Number(bp?.refunds ?? 0) + (bp?.errors?.length ? ", errors=" + bp.errors.join(";") : ""));
      } catch (e) { log("bachs cycle failed: " + (e instanceof Error ? e.message : "unknown")); }
      const silence = payload.webhookSilence ?? {};
      log((plan.hourly?"hourly paid-but-no-access check; ":"")+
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

/** Staging containers probe and log only; owner email is production-only. */
function isStaging() {
  const appEnv = (process.env.APP_ENV || process.env.NEXT_PUBLIC_APP_ENV || "")
    .trim()
    .toLowerCase();
  if (appEnv === "staging") return true;
  try {
    const host = new URL(process.env.NEXT_PUBLIC_SITE_URL || "").hostname.toLowerCase();
    return host.split(".").includes("staging");
  } catch {
    return false;
  }
}

async function probe(url, { acceptAnyHttp = false } = {}) {
  try {
    const response = await fetch(url, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    // The LeadThur webhook route is POST-only, so a GET may legitimately
    // answer 404/405; that still proves the service is up. Gateway-style
    // statuses (502/503/504, Cloudflare 522-524) mean it is not.
    const gatewayDown = [502, 503, 504, 522, 523, 524].includes(response.status);
    const ok = acceptAnyHttp ? !gatewayDown : response.ok;
    let body = null;
    if (ok && !acceptAnyHttp) body = await response.json().catch(() => null);
    return { ok, status: response.status, body, error: ok ? null : "HTTP " + response.status };
  } catch (error) {
    return {
      ok: false,
      status: null,
      body: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * One webhook health verdict. Down means: the local endpoint does not
 * answer, its public URL does not answer, LeadThur forwarding is not
 * configured, or the LeadThur target does not answer.
 */
async function checkWebhookHealth() {
  const problems = [];
  const local = await probe("http://127.0.0.1:" + PORT + "/api/webhooks/paystack");
  if (!local.ok) {
    problems.push("local webhook endpoint down (" + local.error + ")");
  } else if (local.body?.leadthurForwardConfigured !== true) {
    problems.push(
      "LeadThur forwarding not configured (LEADTHUR_PAYSTACK_WEBHOOK_URL unset or invalid on DigitalSkillX)",
    );
  }

  const publicUrl =
    process.env.PAYSTACK_WEBHOOK_PUBLIC_URL?.trim() ||
    "https://www.digitalskillx.com/api/webhooks/paystack";
  if (!isStaging() && publicUrl.toLowerCase() !== "off") {
    const pub = await probe(publicUrl);
    if (!pub.ok) problems.push("public webhook endpoint down: " + publicUrl + " (" + pub.error + ")");
  }

  const healthUrl = process.env.LEADTHUR_HEALTH_URL?.trim();
  const targetUrl = process.env.LEADTHUR_PAYSTACK_WEBHOOK_URL?.trim();
  if (healthUrl) {
    const leadthur = await probe(healthUrl);
    if (!leadthur.ok) problems.push("LeadThur health down: " + healthUrl + " (" + leadthur.error + ")");
  } else if (targetUrl) {
    const leadthur = await probe(targetUrl, { acceptAnyHttp: true });
    if (!leadthur.ok) {
      problems.push("LeadThur webhook target down: " + targetUrl + " (" + leadthur.error + ")");
    }
  } else if (!problems.some((problem) => problem.includes("not configured"))) {
    problems.push("LeadThur webhook target not configured (LEADTHUR_PAYSTACK_WEBHOOK_URL unset)");
  }

  return { ok: problems.length === 0, problems };
}

async function emailOwner(subject, text) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    log("ALERT cannot email owner: RESEND_API_KEY is not set. " + subject);
    return false;
  }
  const fromName = process.env.RESEND_FROM_NAME?.trim() || "DigitalSkillX";
  const fromEmail = process.env.RESEND_FROM_EMAIL?.trim() || "courses@digitalskillx.com";
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromName + " <" + fromEmail + ">",
        to: [OWNER_ALERT_EMAIL],
        subject,
        text,
        html: "<p>" + text.replace(/\n/g, "<br/>") + "</p>",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      log("ALERT owner email failed (HTTP " + response.status + "): " + subject);
      return false;
    }
    return true;
  } catch (error) {
    log(
      "ALERT owner email failed: " +
        (error instanceof Error ? error.message : String(error)) +
        " — " + subject,
    );
    return false;
  }
}

const webhookHealthState = { downSince: null, lastAlertAt: 0, alerted: false };

async function runWebhookHealthCheck() {
  // One replica per ten-minute slot, same advisory-lock pattern as the
  // backfill cycle, so the owner never gets duplicate alerts.
  const client = new pg.Client({
    connectionString: DATABASE_URL,
    connectionTimeoutMillis: 10_000,
    query_timeout: 10_000,
  });
  const slot = Math.floor(Date.now() / HEALTH_INTERVAL_MS);
  let locked = false;
  try {
    await client.connect();
    const result = await client.query(
      "select pg_try_advisory_lock($1::integer, $2::integer) as locked",
      [HEALTH_LOCK_CLASS, slot],
    );
    locked = result.rows[0]?.locked === true;
    if (!locked) return;

    const health = await checkWebhookHealth();
    if (health.ok) {
      if (webhookHealthState.alerted) {
        log("webhook health recovered");
        if (!isStaging()) {
          await emailOwner(
            "Paystack webhook health recovered",
            "The Paystack webhook endpoint serving DigitalSkillX and LeadThur is healthy again.\n" +
              "Checked: local endpoint, public endpoint, and the LeadThur forward target.",
          );
        }
      }
      webhookHealthState.downSince = null;
      webhookHealthState.lastAlertAt = 0;
      webhookHealthState.alerted = false;
      return;
    }

    if (!webhookHealthState.downSince) webhookHealthState.downSince = Date.now();
    log("ALERT webhook health down: " + health.problems.join("; "));
    const due =
      !webhookHealthState.alerted ||
      Date.now() - webhookHealthState.lastAlertAt >= HEALTH_ALERT_REPEAT_MS;
    if (due && !isStaging()) {
      const sent = await emailOwner(
        "Paystack webhook down: DigitalSkillX / LeadThur payments at risk",
        "The 10-minute Paystack webhook health check failed:\n- " +
          health.problems.join("\n- ") +
          "\n\nPaystack must point at https://www.digitalskillx.com/api/webhooks/paystack " +
          "(not backend.leadthur.com). DigitalSkillX forwards each verified event to LeadThur " +
          "at LEADTHUR_PAYSTACK_WEBHOOK_URL on the 207 server. Until this is fixed, new " +
          "LeadThur payments may not be fulfilled automatically; DigitalSkillX buyers are " +
          "still covered by the 5-minute access safety net.",
      );
      if (sent) {
        webhookHealthState.alerted = true;
        webhookHealthState.lastAlertAt = Date.now();
      }
    } else if (due) {
      webhookHealthState.alerted = true;
      webhookHealthState.lastAlertAt = Date.now();
    }
  } catch (error) {
    log(
      "webhook health check failed: " +
        (error instanceof Error ? error.message : "unknown error"),
    );
  } finally {
    // Hold the slot lock until the interval ends so another replica does
    // not repeat this slot's check (and alert) after this one finishes.
    const releaseAt = (slot + 1) * HEALTH_INTERVAL_MS + 1_000;
    while (locked && !stop.requested && Date.now() < releaseAt) await sleep(500);
    if (locked) {
      await client.query("select pg_advisory_unlock($1::integer, $2::integer)", [
        HEALTH_LOCK_CLASS,
        slot,
      ]).catch(() => undefined);
    }
    await client.end().catch(() => undefined);
  }
}

async function webhookHealthLoop() {
  // First check one minute after start (the app is already healthy by
  // then), then on every ten-minute boundary.
  await sleep(60_000);
  while (!stop.requested) {
    const slot = Math.floor(Date.now() / HEALTH_INTERVAL_MS);
    await runWebhookHealthCheck();
    // The check holds its slot lock until the slot ends, so this wait is
    // normally already over and the next slot's check starts at once;
    // it only actually waits when another replica claimed the slot.
    const nextSlot = (slot + 1) * HEALTH_INTERVAL_MS;
    while (!stop.requested && Date.now() < nextSlot) await sleep(500);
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

  log("active; Paystack+Bachs every five minutes (48h), hourly paid-but-no-access (30d), nightly 02:00 Lagos (30d)");
  log("webhook health check active; every ten minutes, owner emailed if down");
  webhookHealthLoop().catch((error) => {
    log(
      "webhook health loop stopped: " +
        (error instanceof Error ? error.message : "unknown error"),
    );
  });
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
