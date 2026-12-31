import "server-only";
import { sendEmail } from "@/lib/email";
import { secureLog } from "@/lib/secure-log";

/**
 * Self-healing access check bookkeeping (owner brief 2026-12-27).
 * The 15-minute cron (app/api/cron/paystack-external-backfill) compares
 * successful Paystack payments with enrolments and auto-enrols anyone
 * missing access through the same fulfillment backend the webhook uses.
 * Each auto-fix is recorded once (unique reference), the owner is emailed
 * per fix, and the 07:00 report reads the 24h count as "Auto-fixed access".
 * Note: a student with enrolment but 0 purchases (e.g. Ajayi Rufus) was
 * granted access by private link or backend enrolment, which creates no
 * transaction row. That is expected, not a missing payment.
 */

export const OWNER_ALERT_EMAIL = "Bamzonline01@gmail.com";

/**
 * Which safety net granted the access. Stored in access_auto_fixes.source
 * (text, no constraint — new nets add a value here, no migration needed) so
 * the 07:00 report can break auto-fixes down per net.
 */
export const ACCESS_FIX_SOURCES = {
  /** 15-minute Paystack backfill cron (app/api/cron/paystack-external-backfill). */
  paystackBackfill: "paystack_backfill",
  /** Buyer landed on /payment-return and the return check granted access. */
  paymentReturn: "payment_return",
  bachsBackfill: "bachs_backfill",
} as const;

export type AccessFixSource = (typeof ACCESS_FIX_SOURCES)[keyof typeof ACCESS_FIX_SOURCES];

export function maskEmail(email: string | null | undefined): string | null {
  if (!email || !email.includes("@")) return null;
  const [local, domain] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

type Db = {
  from: (table: string) => any;
};

export type AutoFixRecord = {
  reference: string;
  productKey?: string | null;
  courseId?: string | null;
  studentId?: string | null;
  buyerEmail?: string | null;
  // Known nets get autocomplete; a new net may pass its own source string.
  source?: AccessFixSource | (string & {});
};

/** Record + owner-notify one auto-fix. Idempotent by reference. */
export async function recordAccessAutoFix(admin: Db, fix: AutoFixRecord): Promise<boolean> {
  const { data, error } = await admin
    .from("access_auto_fixes")
    .insert({
      reference: fix.reference,
      product_key: fix.productKey ?? null,
      course_id: fix.courseId ?? null,
      student_id: fix.studentId ?? null,
      buyer_email_masked: maskEmail(fix.buyerEmail),
      source: fix.source ?? ACCESS_FIX_SOURCES.paystackBackfill,
    })
    .select("id")
    .maybeSingle();
  if (error) {
    // Unique violation = already recorded and owner already notified.
    if (String(error.code) === "23505") return false;
    secureLog("error", "access/self-heal", "record_failed", { error: error.message });
    return false;
  }
  if (!data) return false;
  const sent = await sendEmail({
    to: OWNER_ALERT_EMAIL,
    subject: "Auto-fixed access: a buyer was enrolled automatically",
    html: `<p>A successful payment had no course access. The buyer has now been enrolled and sent their access email.</p><p>Reference: ${fix.reference}<br/>Product: ${fix.productKey ?? "unknown"}<br/>Buyer: ${maskEmail(fix.buyerEmail) ?? "unknown"}<br/>Net: ${fix.source ?? ACCESS_FIX_SOURCES.paystackBackfill}</p>`,
    text: `A successful payment had no course access. The buyer has now been enrolled and sent their access email. Reference: ${fix.reference}. Product: ${fix.productKey ?? "unknown"}. Buyer: ${maskEmail(fix.buyerEmail) ?? "unknown"}. Net: ${fix.source ?? ACCESS_FIX_SOURCES.paystackBackfill}.`,
    allowInternal: true,
  }).catch(() => null);
  if (sent && "messageId" in sent) {
    await admin
      .from("access_auto_fixes")
      .update({ owner_notified_at: new Date().toISOString() })
      .eq("reference", fix.reference);
  }
  return true;
}

/** 07:00 report line data, with the per-net breakdown. */
export async function getAutoFixedAccessSummary24h(
  admin: Db,
): Promise<{ count: number; bySource: Record<string, number>; line: string }> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await admin
    .from("access_auto_fixes")
    .select("source")
    .gte("created_at", since)
    .limit(10000);
  const bySource: Record<string, number> = {};
  if (!error) {
    for (const row of data ?? []) {
      const source = String(row.source ?? "unknown");
      bySource[source] = (bySource[source] ?? 0) + 1;
    }
  }
  const count = Object.values(bySource).reduce((a, n) => a + n, 0);
  const breakdown = Object.entries(bySource)
    .sort((a, b) => b[1] - a[1])
    .map(([source, n]) => `${source}: ${n}`)
    .join(", ");
  return {
    count,
    bySource,
    line: breakdown
      ? `Auto-fixed access (24h): ${count} (${breakdown})`
      : `Auto-fixed access (24h): ${count}`,
  };
}
