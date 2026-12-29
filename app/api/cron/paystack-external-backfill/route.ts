import { NextResponse, type NextRequest } from "next/server";
import { verifyCronSecret } from "@/lib/cron-auth";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import {
  backfillRecentAiAppPayments,
  reconcileHeldExternalPayments,
} from "@/lib/paystack-external-refulfill";
import { secureLog } from "@/lib/secure-log";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import {
  getAutoFixedAccessSummary24h,
  recordAccessAutoFix,
  OWNER_ALERT_EMAIL,
} from "@/lib/access-self-heal";
import { sendEmail } from "@/lib/email";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

const HOUR_MS = 60 * 60 * 1000;
const WEBHOOK_SILENCE_MS = 6 * HOUR_MS;
// In-process owner-alert cooldown for webhook silence. The access safety
// scheduler's advisory lock means one caller per slot, so this bounds the
// alert to at most one email per six hours per process while silence lasts.
let lastWebhookSilenceAlertAt = 0;

/**
 * Parse ?window=48h | 30d (also any <n>h / <n>d between 1h and 31d).
 * Missing window defaults to the scheduler's regular 48h net; an invalid
 * value is rejected rather than silently shrinking or widening the scan.
 */
function parseWindow(raw: string | null): { label: string; since: Date } | null {
  const value = (raw ?? "48h").trim().toLowerCase();
  const match = /^(\d+)(h|d)$/.exec(value);
  if (!match) return null;
  const amount = Number(match[1]);
  const windowMs = amount * (match[2] === "d" ? 24 * HOUR_MS : HOUR_MS);
  if (!Number.isFinite(windowMs) || windowMs < HOUR_MS || windowMs > 31 * 24 * HOUR_MS) {
    return null;
  }
  return { label: value, since: new Date(Date.now() - windowMs) };
}

type AdminClient = Awaited<ReturnType<typeof createAdminClientAsync>>;

/**
 * Webhook silence: Paystack took matched payments in the last six hours,
 * but no transaction was fulfilled by the webhook in that period, so the
 * backfill net is the only thing giving buyers access. Zero sales in the
 * period is never silence. Webhook-fulfilled rows are external rows with
 * paystack_data.webhook_event = "charge.success" plus native checkout rows
 * (paystack_data is the webhook payload, so no webhook_event key);
 * backfill-fulfilled rows carry "admin.refulfill*" and do not count.
 */
async function checkWebhookSilence(admin: AdminClient, matchedLast6h: number) {
  const sinceIso = new Date(Date.now() - WEBHOOK_SILENCE_MS).toISOString();
  const { data: recent, error } = await admin
    .from("transactions")
    .select("created_at, paystack_data, provider")
    .eq("status", "success")
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) {
    secureLog("error", "cron/paystack-external-backfill", "webhook_silence_check_failed", {
      error: error.message,
    });
    return { silent: false, matchedLast6h, webhookLast6h: null, lastWebhookAt: null };
  }
  const webhookRows = (recent ?? []).filter((row) => {
    // Bachs rows share this table; only Paystack rows prove the Paystack
    // webhook is alive (non-Bachs provider means Paystack, per guest-checkout).
    if (row.provider === "bachs") return false;
    const data = row.paystack_data as { webhook_event?: unknown } | null;
    const webhookEvent = data?.webhook_event;
    return webhookEvent === "charge.success" || webhookEvent == null;
  });
  let lastWebhookAt: string | null = webhookRows[0]?.created_at ?? null;
  if (!lastWebhookAt) {
    const { data: latest } = await admin
      .from("transactions")
      .select("created_at")
      .eq("status", "success")
      .eq("paystack_data->>webhook_event", "charge.success")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    lastWebhookAt = latest?.created_at ?? null;
  }
  const silent = matchedLast6h > 0 && webhookRows.length === 0;
  if (silent) {
    secureLog("error", "cron/paystack-external-backfill", "webhook_silence", {
      matchedLast6h,
      lastWebhookAt,
    });
    if (Date.now() - lastWebhookSilenceAlertAt >= WEBHOOK_SILENCE_MS) {
      const sent = await sendEmail({
        to: OWNER_ALERT_EMAIL,
        subject: "Paystack webhook silence: buyers are being enrolled by the safety net",
        html: `<p>Paystack took ${matchedLast6h} matched payment(s) in the last 6 hours, but no payment was fulfilled by the Paystack webhook in that period${lastWebhookAt ? ` (last webhook-fulfilled payment: ${lastWebhookAt})` : ""}.</p><p>The access safety net is enrolling buyers and sending access emails automatically, so no buyer is locked out. Please check the Paystack webhook endpoint when you can.</p>`,
        text: `Paystack took ${matchedLast6h} matched payment(s) in the last 6 hours, but no payment was fulfilled by the Paystack webhook in that period${lastWebhookAt ? ` (last webhook-fulfilled payment: ${lastWebhookAt})` : ""}. The access safety net is enrolling buyers and sending access emails automatically, so no buyer is locked out. Please check the Paystack webhook endpoint when you can.`,
        allowInternal: true,
      }).catch(() => null);
      if (sent && "messageId" in sent) lastWebhookSilenceAlertAt = Date.now();
    }
  }
  return { silent, matchedLast6h, webhookLast6h: webhookRows.length, lastWebhookAt };
}

/**
 * Scheduled recovery for Paystack Payment Page (₦14,999) purchases that missed
 * webhook fulfillment during outages or Paystack connectivity blips.
 * Called in-container by scripts/access-safety-scheduler.mjs every five
 * minutes with window=48h, and nightly at 02:00 Africa/Lagos with
 * window=30d.
 *
 * Auth: Authorization: Bearer $CRON_SECRET
 * Query: ?window=48h|30d&limit=10&forceEmail=1
 */
export async function GET(request: NextRequest) {
  const auth = verifyCronSecret(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const window = parseWindow(request.nextUrl.searchParams.get("window"));
  if (!window) {
    return NextResponse.json(
      { ok: false, error: "Invalid window. Use e.g. window=48h or window=30d." },
      { status: 400 },
    );
  }

  await bootstrapRuntimeSecrets();

  const limitRaw = Number(request.nextUrl.searchParams.get("limit") ?? "8");
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 20) : 8;
  const forceEmail = request.nextUrl.searchParams.get("forceEmail") === "1";

  const result = await backfillRecentAiAppPayments({
    perPage: 100,
    // The nightly 30d scan may need more pages than the 48h net.
    maxScan: window.label.endsWith("d") ? 2000 : 1000,
    limit,
    forceEmail,
    since: window.since,
  });

  // Recorded payments that waited for a course to be published or for an interrupted run.
  const reconciled = await reconcileHeldExternalPayments({ limit });

  if (!result.ok) {
    secureLog("error", "cron/paystack-external-backfill", "failed", {
      error: result.error,
      window: window.label,
    });
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  }

  // Alert-only sales (Done-For-You) are recorded + owner-alerted, never
  // enrolled, so they are not access auto-fixes.
  const newlyFulfilled = result.results.filter(
    (row) => row.ok === true && row.alreadyFulfilled !== true && row.alertOnly !== true,
  );
  // Self-healing bookkeeping: record each auto-fix once, email owner per fix.
  const admin = await createAdminClientAsync();
  let autoFixed = 0;
  for (const row of newlyFulfilled) {
    if (await recordAccessAutoFix(admin, {
      reference: String(row.reference),
      productKey: (row.productKey as string) ?? null,
      courseId: (row.courseId as string) ?? null,
      studentId: (row.studentId as string) ?? null,
      buyerEmail: (row.email as string) ?? (row.customerEmail as string) ?? null,
    })) autoFixed += 1;
  }
  const autoFixedSummary = await getAutoFixedAccessSummary24h(admin).catch(() => null);
  const webhookSilence = await checkWebhookSilence(admin, result.matchedLast6h).catch(() => ({
    silent: false,
    matchedLast6h: result.matchedLast6h,
    webhookLast6h: null,
    lastWebhookAt: null,
  }));
  const emailRepaired = result.results.filter((row) => row.ok === true);
  const failed = result.results.filter((row) => row.ok !== true);

  secureLog("info", "cron/paystack-external-backfill", "done", {
    window: window.label,
    scanned: result.scanned,
    matched: result.matchedAmount,
    newlyFulfilled: newlyFulfilled.length,
    autoFixed,
    autoFixedAccess24h: autoFixedSummary?.count ?? null,
    failed: failed.length,
    unmatchedRecorded: result.unmatchedRecorded,
    alertOnly: result.alertOnly,
    webhookSilent: webhookSilence.silent,
  });

  return NextResponse.json({
    ok: true,
    window: window.label,
    windowStart: result.windowStart,
    scanned: result.scanned,
    matchedAmount: result.matchedAmount,
    newlyFulfilled: newlyFulfilled.length,
    autoFixed,
    autoFixedAccess24h: autoFixedSummary?.count ?? null,
    succeeded: emailRepaired.length,
    failed: failed.length,
    unmatchedRecorded: result.unmatchedRecorded,
    alertOnly: result.alertOnly,
    webhookSilence,
    results: result.results,
    reconciled: reconciled.ok
      ? {
          fulfilled: reconciled.results.filter((row) => row.ok === true).length,
          failed: reconciled.results.filter((row) => row.ok !== true).length,
          stillDraft: reconciled.stillDraft,
          unattributed: reconciled.unattributed,
          unmatchedRetried: reconciled.unmatchedRetried,
          unmatchedResolved: reconciled.unmatchedResolved,
          noEnrolmentAlerts: reconciled.noEnrolmentAlerts,
        }
      : { error: reconciled.error },
  });
}
