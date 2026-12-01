#!/usr/bin/env node
/**
 * One-off targeted resend of the 2026-11-29 tutorial announcement.
 *
 * Background (2026-11-29 incident): the Admin → Announcements blast for the
 * AI Ads Automation Masterclass fired all 62 sends in one second; Resend
 * (10 requests/second limit) accepted 10 (9 delivered, 1 suppressed) and
 * rejected 52 with rate_limit_exceeded. The old sender counted attempts as
 * sent and never retried, so 52 enrolled students never received the email.
 * (All 62 did receive the in-app dashboard announcement — untouched by this
 * script.)
 *
 * This script emails ONLY the students who never got the email:
 *   targets = the ORIGINAL blast audience (the 62 per-student notification
 *             rows the 2026-11-29 blast created, 08:33 UTC burst)
 *             − addresses Resend already accepted for this subject today
 *             − addresses Resend reports as suppressed
 * Expected: 62 resolved, 10 excluded, 52 targets. Any other count ABORTS.
 *
 * Recipient resolution is pinned to the blast's own notification records
 * (public.notifications, type='announcement', this subject, blast window),
 * then profiles with role='student', is_suspended=false, non-blank email,
 * deduped by profile. It deliberately does NOT resolve from current
 * enrollments: students who enrolled after 2026-11-29 were never part of
 * the blast and must not receive this resend.
 * (That resolver has no separate unsubscribe list: admins are excluded by
 * the role filter, suspended accounts by is_suspended, and synthetic test
 * inboxes — cert+/stress+/…@digitalskillx.com — are skipped exactly as
 * sendEmail skips them via lib/email/synthetic-recipient.ts.)
 *
 * Reconciliation is mandatory: the already-accepted set is read from the
 * Resend API (RESEND_WEBHOOK_API_KEY, the full-access key) BEFORE any send.
 * If that query fails, the script ABORTS — it never sends unreconciled.
 *
 * Email HTML replicates the blast rendering: lib/email/templates.ts
 * announcement template (shell) over the body converted with
 * proseToEmailHtml (lib/announcement-recipients.ts), with the course's
 * Telegram link on its own line directly after the Telegram heading,
 * exactly as inserted in the original blast.
 *
 * Usage (production, inside the app container):
 *   node scripts/announcement-resend-2026-11-29.mjs            # dry run (default)
 *   node scripts/announcement-resend-2026-11-29.mjs --apply    # send to the targets
 *
 * Requires DATABASE_URL and RESEND_WEBHOOK_API_KEY; --apply also requires
 * RESEND_API_KEY. RESEND_FROM_EMAIL / RESEND_FROM_NAME default to the
 * platform sender (courses@digitalskillx.com / DigitalSkillX). No secret
 * values are printed; recipient emails are masked in the output.
 */
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const SUBJECT = "New Tutorial: How to Use Muse AI to Automate Your Content and Run Ads";
const COURSE_TITLE = "AI Ads Automation Masterclass";
/** Start of the blast day, Africa/Lagos (the blast went out 2026-11-29 ~09:33 WAT). */
const BLAST_DAY_START_MS = Date.parse("2026-11-29T00:00:00+01:00");
const PACE_MS = 150;
const BACKOFF_MS = [1000, 2000, 4000];
const MAX_ATTEMPTS = 4;
const RESEND_API = "https://api.resend.com";

const BODY_TEXT = `Hello,

I just uploaded a new practical tutorial inside your AI Ads Automation Masterclass dashboard.

This time, I'm showing you how to take your AI advertising and content creation to another level using Muse AI.

In this tutorial, you'll learn:

1. How to access Muse AI for free.
2. How to access over one billion tokens on Muse.
3. How to use AI agents without paying for expensive AI tools.
4. How to automate your content creation using Muse AI.
5. How to use Muse AI to help set up Facebook and Instagram advertising campaigns.
6. How to put AI agents to work for your business, content and advertising activities.

The goal is simple: I want you to understand how to use AI to reduce the manual work involved in creating content and running advertisements.

Don't just watch the tutorial. Follow the steps and put what you learn into practice.

JOIN OUR TELEGRAM COMMUNITY
https://t.me/+T9fIhfw3YGo4ZWI0

I have also provided a Telegram group where you can ask questions, share your challenges and interact with other students.

Join the group using the Telegram link included in the course announcement.

When you join, introduce yourself and feel free to ask any questions about the tutorial or your AI advertising setup.

Please log in to your course dashboard and watch the new tutorial today.

More practical lessons are coming.

Bamidele`;

/* ------------------------------------------------------------------------ */
/* Rendering — verbatim replicas of the app code paths used by the blast     */
/* ------------------------------------------------------------------------ */

/** lib/announcement-recipients.ts proseToEmailHtml (plain text → paragraphs). */
export function proseToEmailHtml(text) {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => block.replace(/\n/g, "<br/>"));
  if (paragraphs.length === 0) return "";
  return paragraphs
    .map(
      (block) =>
        `<p style="margin:0 0 16px;padding:0;font-size:15px;line-height:1.7;color:#334155">${block}</p>`,
    )
    .join("");
}

/** lib/email/templates.ts shell() with no CTA, as used by the announcement template. */
export function announcementEmailHtml(subject, bodyHtml) {
  const BRAND = "#dc2626";
  const PLATFORM = "DigitalSkillX";
  const PARENT = "Pdigital MarketStore Ltd";
  return `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="font-size:18px;font-weight:bold;letter-spacing:0.02em;margin-bottom:20px;color:${BRAND}">${PLATFORM}</div>
    <div style="background:#fff;border-radius:12px;padding:36px 32px;border:1px solid #e2e8f0">
      <h1 style="font-size:22px;line-height:1.35;margin:0 0 20px;font-weight:bold;color:#0f172a">${subject}</h1>
      <div style="font-size:15px;line-height:1.7;color:#334155">${bodyHtml}</div>
      
    </div>
    <p style="font-size:12px;line-height:1.6;color:#94a3b8;text-align:center;margin:28px 0 0">${PLATFORM} by ${PARENT} · RC 8015428 · Lagos, Nigeria</p>
  </div></body></html>`;
}

export function renderAnnouncementHtml() {
  return announcementEmailHtml(SUBJECT, proseToEmailHtml(BODY_TEXT));
}

/* ------------------------------------------------------------------------ */
/* Pure helpers (mirrors of the app logic they replicate)                    */
/* ------------------------------------------------------------------------ */

export function maskEmail(email) {
  const [local, domain] = String(email ?? "").split("@");
  if (!domain) return "***";
  return `${(local ?? "").slice(0, 2)}***@${domain}`;
}

/** lib/email/synthetic-recipient.ts isSyntheticTestRecipient, verbatim. */
export function isSyntheticTestRecipient(email) {
  const normalized = String(email).trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at < 0) return false;
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  if (domain !== "digitalskillx.com") return false;
  return /^(cert|csv-cert|stress|paystack-cert|rc-|accept|csv-accept|gate-|mark-complete|course-access)\+/.test(
    local,
  );
}

/**
 * Same key derivation as lib/announcements/send.ts announcementIdempotencyKey
 * with the action's keySeed for a single-course audience, so these sends
 * deduplicate against the (fixed) blast path as well as against each other.
 */
export function resendIdempotencyKey({ courseId, html, recipient }) {
  const hash = createHash("sha256")
    .update(`courses:${courseId}`)
    .update("\n")
    .update(SUBJECT)
    .update("\n")
    .update(html)
    .update("\n")
    .update(recipient.id)
    .update("\n")
    .update(String(recipient.email).trim().toLowerCase())
    .digest("hex");
  return `announcement-${hash}`;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------------ */
/* Recipient resolution (SQL replica of resolveAnnouncementRecipients)       */
/* ------------------------------------------------------------------------ */

async function resolveRecipients(client) {
  const { rows: courses } = await client.query(
    `select id, title from public.courses where title = $1`,
    [COURSE_TITLE],
  );
  if (courses.length !== 1) {
    throw new Error(
      `Expected exactly one course titled "${COURSE_TITLE}", found ${courses.length}. Aborting.`,
    );
  }
  const courseId = courses[0].id;

  // Recipients are pinned to the ORIGINAL blast audience: the per-student
  // notification rows the 2026-11-29 blast itself created (62 rows / 62
  // students in the 08:33 UTC burst, verified in production). Resolving from
  // current enrollments would wrongly include students who enrolled after
  // the blast and were never part of it.
  const { rows: blastRows } = await client.query(
    `select distinct student_id from public.notifications
      where type = 'announcement' and title = $1
        and created_at >= '2026-11-29T08:30:00Z'
        and created_at < '2026-11-29T08:40:00Z'`,
    [SUBJECT],
  );
  const studentIds = blastRows.map((r) => r.student_id).filter(Boolean);
  if (studentIds.length === 0) return { courseId, recipients: [] };

  const { rows: profiles } = await client.query(
    `select id, email, full_name from public.profiles
      where id = any($1::uuid[])
        and role = 'student'
        and is_suspended = false
        and email is not null
        and btrim(email) <> ''
      order by email asc`,
    [studentIds],
  );

  // Dedup by profile id (the resolver keys a Map by id), then normalise.
  const byId = new Map();
  for (const row of profiles) {
    if (!String(row.email ?? "").trim()) continue;
    byId.set(row.id, { id: row.id, email: String(row.email).trim(), full_name: row.full_name });
  }
  return { courseId, recipients: [...byId.values()] };
}

/* ------------------------------------------------------------------------ */
/* Resend reconciliation (read-only; failure aborts the run)                 */
/* ------------------------------------------------------------------------ */

async function resendGet(path, apiKey) {
  const res = await fetch(`${RESEND_API}${path}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Resend GET ${path} failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  return res.json();
}

/**
 * Returns { accepted: Set<lowercased email>, suppressed: Set<lowercased email> }
 * for emails with the announcement subject sent on the blast day.
 */
async function reconcileWithResend(apiKey) {
  const matching = [];
  let after = null;
  for (let page = 0; page < 20; page += 1) {
    const query = new URLSearchParams({ limit: "100" });
    if (after) query.set("after", after);
    const list = await resendGet(`/emails?${query.toString()}`, apiKey);
    const items = Array.isArray(list?.data) ? list.data : [];
    if (items.length === 0) break;

    let pageHasBlastDayItem = false;
    for (const item of items) {
      const createdMs = Date.parse(item.created_at ?? "");
      if (Number.isFinite(createdMs) && createdMs >= BLAST_DAY_START_MS) {
        pageHasBlastDayItem = true;
        if (item.subject === SUBJECT) matching.push(item);
      }
    }
    after = items[items.length - 1]?.id ?? null;
    if (!list.has_more || !after) break;
    // The list is newest-first: once a whole page predates the blast day we
    // have seen every email that could match.
    if (!pageHasBlastDayItem) break;
  }

  const accepted = new Set();
  const suppressed = new Set();
  for (const item of matching) {
    const tos = Array.isArray(item.to) ? item.to : [item.to];
    for (const to of tos) {
      if (to) accepted.add(String(to).trim().toLowerCase());
    }
    // Delivery state lives on the email detail (last_event). A failure here
    // is not fatal: the address is already excluded via `accepted`.
    try {
      const detail = await resendGet(`/emails/${item.id}`, apiKey);
      if (detail?.last_event === "suppressed") {
        for (const to of tos) {
          if (to) suppressed.add(String(to).trim().toLowerCase());
        }
      }
    } catch {
      // ignore — see above
    }
  }
  return { accepted, suppressed, matchedEmails: matching.length };
}

/* ------------------------------------------------------------------------ */
/* Sending (--apply only)                                                    */
/* ------------------------------------------------------------------------ */

async function sendOne({ apiKey, from, html, recipient, idempotencyKey }) {
  let lastError = "unknown error";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const res = await fetch(`${RESEND_API}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({ from, to: [recipient.email], subject: SUBJECT, html }),
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      return { ok: true, messageId: data?.id ?? null, attempts: attempt };
    }
    const body = await res.json().catch(() => null);
    lastError = body?.message ?? `HTTP ${res.status}`;
    const rateLimited =
      res.status === 429 || body?.name === "rate_limit_exceeded";
    if (!rateLimited || attempt === MAX_ATTEMPTS) {
      return { ok: false, error: lastError, attempts: attempt };
    }
    await sleep(BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)]);
  }
  return { ok: false, error: lastError, attempts: MAX_ATTEMPTS };
}

/* ------------------------------------------------------------------------ */
/* Main                                                                      */
/* ------------------------------------------------------------------------ */

async function main() {
  const apply = process.argv.slice(2).includes("--apply");
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const webhookKey = process.env.RESEND_WEBHOOK_API_KEY?.trim();
  const sendKey = process.env.RESEND_API_KEY?.trim();
  if (!databaseUrl) {
    console.error("[announcement-resend] DATABASE_URL is not set");
    process.exit(2);
  }
  if (!webhookKey) {
    console.error("[announcement-resend] RESEND_WEBHOOK_API_KEY is not set (needed for reconciliation)");
    process.exit(2);
  }
  if (apply && !sendKey) {
    console.error("[announcement-resend] RESEND_API_KEY is not set (needed for --apply)");
    process.exit(2);
  }
  const fromEmail = process.env.RESEND_FROM_EMAIL?.trim() || "courses@digitalskillx.com";
  const fromName = process.env.RESEND_FROM_NAME?.trim() || "DigitalSkillX";
  const from = `${fromName} <${fromEmail}>`;

  console.log(`[announcement-resend] mode: ${apply ? "APPLY" : "DRY RUN (no emails will be sent)"}`);

  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  let resolved;
  try {
    resolved = await resolveRecipients(client);
  } finally {
    await client.end();
  }
  const { courseId, recipients } = resolved;
  console.log(`[announcement-resend] course: ${COURSE_TITLE} (${courseId})`);
  console.log(`[announcement-resend] resolved recipients (original blast audience): ${recipients.length} (expected 62)`);

  // Mandatory reconciliation — any failure aborts before a single send.
  let recon;
  try {
    recon = await reconcileWithResend(webhookKey);
  } catch (err) {
    console.error(`[announcement-resend] ABORT: Resend reconciliation failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(3);
  }
  console.log(
    `[announcement-resend] reconciliation: ${recon.matchedEmails} email(s) with this subject today, ` +
      `${recon.accepted.size} accepted address(es) (expected 10), ${recon.suppressed.size} suppressed (expected 1)`,
  );

  const synthetic = [];
  const targets = [];
  const alreadyAccepted = [];
  const suppressedExcluded = [];
  for (const recipient of recipients) {
    const key = recipient.email.toLowerCase();
    if (isSyntheticTestRecipient(recipient.email)) {
      synthetic.push(recipient);
    } else if (recon.accepted.has(key)) {
      alreadyAccepted.push(recipient);
    } else if (recon.suppressed.has(key)) {
      suppressedExcluded.push(recipient);
    } else {
      targets.push(recipient);
    }
  }
  console.log(
    `[announcement-resend] excluded: ${alreadyAccepted.length} already accepted, ` +
      `${suppressedExcluded.length} suppressed, ${synthetic.length} synthetic test`,
  );
  console.log(`[announcement-resend] targets: ${targets.length} (expected 52)`);
  for (const target of targets) {
    console.log(`  - ${maskEmail(target.email)}`);
  }
  if (recipients.length !== 62 || targets.length !== 52) {
    console.error(
      `[announcement-resend] ABORT: expected exactly 62 resolved / 52 targets, got ${recipients.length} / ${targets.length}. No emails sent.`,
    );
    process.exit(4);
  }

  if (!apply) {
    console.log("[announcement-resend] DRY RUN complete. Re-run with --apply to send to the targets above.");
    return;
  }

  const html = renderAnnouncementHtml();
  const totals = { accepted: 0, failed: 0 };
  let first = true;
  for (const recipient of targets) {
    if (!first) await sleep(PACE_MS);
    first = false;
    const outcome = await sendOne({
      apiKey: sendKey,
      from,
      html,
      recipient,
      idempotencyKey: resendIdempotencyKey({ courseId, html, recipient }),
    });
    if (outcome.ok) {
      totals.accepted += 1;
      console.log(`  ✓ ${maskEmail(recipient.email)} accepted id=${outcome.messageId ?? "?"} attempts=${outcome.attempts}`);
    } else {
      totals.failed += 1;
      console.log(`  ✗ ${maskEmail(recipient.email)} FAILED after ${outcome.attempts} attempt(s): ${outcome.error}`);
    }
  }
  console.log(`[announcement-resend] totals: accepted=${totals.accepted} failed=${totals.failed} of ${targets.length} targets`);
  if (totals.failed > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
