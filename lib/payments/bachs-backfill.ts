import "server-only";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { completePaidCheckout } from "@/lib/guest-checkout";
import { listBachs, getBachsPayment, type BachsListItem } from "@/lib/payments/bachs";
import { fulfilBachsCheckoutById } from "@/lib/payments/bachs-external-server";
import { recordAccessAutoFix, ACCESS_FIX_SOURCES } from "@/lib/access-self-heal";
import { secureLog } from "@/lib/secure-log";

/**
 * Bachs safety nets (same cadence as Paystack): the access-safety
 * scheduler calls /api/cron/bachs-backfill every 5 minutes (48h),
 * hourly (30d paid-but-no-access) and nightly 02:00 Lagos (30d).
 * Three passes, all idempotent (completePaidCheckout / external
 * fulfilment never enrol or email twice):
 *  1. Local pending Bachs transactions in window -> verify + fulfil.
 *  2. Bachs payments list: succeeded payments in window whose
 *     reference/checkout is not already success locally -> fulfil
 *     (native reference, else external checkout by id).
 *  3. Bachs refunds list: stamp matching transactions
 *     provider_data.bachs_refund for the 07:00 report. Access is
 *     NEVER removed automatically; owner decides.
 */
const PAID = new Set(["succeeded", "success", "paid", "completed", "complete"]);
function itemTime(i: BachsListItem): number {
  const raw = i.created_at ?? i.createdAt ?? (i as any).paid_at ?? (i as any).completed_at;
  const t = raw ? Date.parse(String(raw)) : NaN;
  return Number.isFinite(t) ? t : 0;
}
function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export async function backfillBachsPayments(since: Date) {
  const admin = await createAdminClientAsync();
  const sinceIso = since.toISOString();
  let scanned = 0, fulfilled = 0, already = 0, failed = 0, refunds = 0;
  const errors: string[] = [];

  // Pass 1: local pending Bachs rows.
  const { data: pending } = await admin.from("transactions")
    .select("reference, course_id, student_id")
    .eq("provider", "bachs").eq("status", "pending")
    .gte("created_at", sinceIso).order("created_at", { ascending: true }).limit(100);
  for (const tx of pending ?? []) {
    scanned++;
    const r = await completePaidCheckout(tx.reference).catch(() => null);
    if (r?.ok) {
      if ((r as any).alreadyFulfilled) already++;
      else {
        fulfilled++;
        await recordAccessAutoFix(admin as any, {
          reference: tx.reference, courseId: tx.course_id, studentId: tx.student_id,
          buyerEmail: (r as any).buyerEmail ?? null, source: ACCESS_FIX_SOURCES.bachsBackfill,
        }).catch(() => false);
      }
    } else failed++;
  }

  // Pass 2: Bachs payments list (external links + any missed native).
  let payments: BachsListItem[] = [];
  try { payments = await listBachs("/v1/payments", 500); }
  catch (e) { errors.push("payments_list: " + (e instanceof Error ? e.message : "failed")); }
  for (const pay of payments) {
    const status = String(pay.status ?? pay.payment_status ?? "").toLowerCase();
    if (!PAID.has(status)) continue;
    const t = itemTime(pay);
    if (t && t < since.getTime()) continue;
    scanned++;
    const reference = str(pay.reference);
    let checkoutId = str(pay.checkout_id) ?? str((pay as any).checkout?.id);
    // Already success locally?
    const refs = [reference, checkoutId].filter(Boolean) as string[];
    let done = false;
    for (const ref of refs) {
      const { data } = await admin.from("transactions").select("reference,status")
        .eq("reference", ref).maybeSingle();
      if (data?.status === "success") { done = true; break; }
      if (data && data.status === "pending") {
        const r = await completePaidCheckout(ref).catch(() => null);
        if (r?.ok) { fulfilled++; done = true; }
        break;
      }
    }
    if (done) { already++; continue; }
    if (!checkoutId && pay.id) {
      const full = await getBachsPayment(String(pay.id)).catch(() => null);
      checkoutId = str((full as any)?.checkout_id) ?? str((full as any)?.checkout?.id);
    }
    if (checkoutId) {
      const r = await fulfilBachsCheckoutById(checkoutId, admin as any).catch(() => null);
      if (r?.ok) { (r as any).alreadyFulfilled ? already++ : fulfilled++; }
      else failed++;
    } else failed++;
  }

  // Pass 3: refunds -> stamp for report, never remove access.
  let refundItems: BachsListItem[] = [];
  try { refundItems = await listBachs("/v1/refunds", 200); }
  catch (e) { errors.push("refunds_list: " + (e instanceof Error ? e.message : "failed")); }
  for (const rf of refundItems) {
    const t = itemTime(rf);
    if (t && t < since.getTime()) continue;
    const paymentId = str((rf as any).payment_id) ?? str((rf as any).charge_id) ?? str((rf as any).charge?.id);
    const reference = str(rf.reference);
    let tx: any = null;
    if (reference) tx = (await admin.from("transactions").select("reference,provider_data").eq("reference", reference).maybeSingle()).data;
    if (!tx && paymentId) tx = (await admin.from("transactions").select("reference,provider_data").eq("provider", "bachs").eq("provider_data->>bachs_payment_id", paymentId).maybeSingle()).data;
    if (!tx) continue;
    const pd = tx.provider_data && typeof tx.provider_data === "object" ? tx.provider_data : {};
    if ((pd as any).bachs_refund?.id === rf.id) continue;
    await admin.from("transactions").update({
      provider_data: { ...pd, bachs_refund: { id: rf.id ?? null, amount: rf.amount ?? null, currency: rf.currency ?? "USD", status: rf.status ?? null, at: new Date(t || Date.now()).toISOString() } },
    }).eq("reference", tx.reference);
    refunds++;
  }

  secureLog("info", "cron/bachs-backfill", "done", { since: sinceIso, scanned, fulfilled, already, failed, refunds, errors });
  return { ok: errors.length === 0, scanned, fulfilled, already, failed, refunds, errors };
}
