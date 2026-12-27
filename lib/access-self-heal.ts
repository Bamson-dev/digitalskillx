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
  source?: string;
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
      source: fix.source ?? "paystack_backfill",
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
    html: `<p>A successful Paystack payment had no course access. The buyer has now been enrolled and sent their access email.</p><p>Reference: ${fix.reference}<br/>Product: ${fix.productKey ?? "unknown"}<br/>Buyer: ${maskEmail(fix.buyerEmail) ?? "unknown"}</p>`,
    text: `A successful Paystack payment had no course access. The buyer has now been enrolled and sent their access email. Reference: ${fix.reference}. Product: ${fix.productKey ?? "unknown"}. Buyer: ${maskEmail(fix.buyerEmail) ?? "unknown"}.`,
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

/** 07:00 report line data. */
export async function getAutoFixedAccessSummary24h(admin: Db): Promise<{ count: number; line: string }> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await admin
    .from("access_auto_fixes")
    .select("id")
    .gte("created_at", since)
    .limit(10000);
  const count = error ? 0 : (data ?? []).length;
  return { count, line: `Auto-fixed access (24h): ${count}` };
}
