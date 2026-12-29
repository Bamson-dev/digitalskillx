import type { Metadata } from "next";
import Link from "next/link";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { refulfillPaystackExternalByReference } from "@/lib/paystack-external-refulfill";
import { ACCESS_FIX_SOURCES, recordAccessAutoFix } from "@/lib/access-self-heal";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { secureLog } from "@/lib/secure-log";

export const metadata: Metadata = {
  title: "Payment confirmed",
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Return-check safety net: Paystack Payment Pages redirect the buyer here
 * (/payment-return?reference=...) after payment. The reference is re-verified
 * with Paystack through the existing refulfill backend — the same fulfillment
 * path the webhook uses — so a buyer whose webhook was missed is enrolled and
 * emailed on the spot instead of waiting for the 15-minute backfill cron.
 * Idempotent: an already-settled payment short-circuits before any Paystack
 * call, and refulfill itself never double-enrols or double-emails.
 * Nothing about the buyer is rendered; the reference alone proves nothing
 * until Paystack confirms it server-side.
 */

const REFERENCE_RE = /^[A-Za-z0-9._-]{4,128}$/;

type Outcome = "in" | "alert_only" | "unconfirmed" | "missing_reference";

async function checkPayment(reference: string): Promise<Outcome> {
  await bootstrapRuntimeSecrets();
  const admin = await createAdminClientAsync();

  // Already settled (webhook or an earlier net beat us): no Paystack call.
  const { data: tx } = await admin
    .from("transactions")
    .select("status, student_id, course_id, paystack_data")
    .eq("reference", reference)
    .maybeSingle();
  if (tx?.status === "success" && tx.student_id && tx.course_id) {
    const { data: enrollment } = await admin
      .from("enrollments")
      .select("id")
      .eq("student_id", tx.student_id)
      .eq("course_id", tx.course_id)
      .maybeSingle();
    const emailSentAt = (tx.paystack_data as Record<string, unknown> | null)
      ?.access_email_sent_at;
    if (enrollment && emailSentAt) return "in";
    // Enrolled but the access email never landed: fall through to refulfill,
    // which resends it. Enrolled with no external metadata (internal
    // checkout) also falls through and may 422 — handled below.
    if (enrollment && !tx.paystack_data) return "in";
  }

  const result = await refulfillPaystackExternalByReference(reference, {
    trackPurchase: true,
  });
  if (!result.ok) {
    // A settled internal-checkout payment is not an external Payment Page
    // product (422), but the buyer still has access — do not alarm them.
    if (result.status === 422 && tx?.status === "success" && tx.student_id) {
      return "in";
    }
    secureLog("warn", "payment-return", "unconfirmed", {
      reference,
      status: result.status,
    });
    return "unconfirmed";
  }

  // Alert-only sale (Done-For-You Business): recorded and the owner is
  // alerted for manual fulfilment. No course access was granted, so this
  // is not an access auto-fix and the buyer must not be told to check
  // email for login details.
  if (result.alertOnly) return "alert_only";

  // This net granted the access (webhook missed it): record it per-net and
  // notify the owner, exactly like the backfill cron does.
  if (!result.alreadyFulfilled) {
    await recordAccessAutoFix(admin, {
      reference: result.reference,
      productKey: result.productKey ?? null,
      courseId: result.courseId ?? null,
      studentId: result.studentId ?? null,
      buyerEmail: result.customerEmail ?? null,
      source: ACCESS_FIX_SOURCES.paymentReturn,
    }).catch(() => false);
  }
  return "in";
}

export default async function PaymentReturnPage({
  searchParams,
}: {
  searchParams?: { reference?: string; trxref?: string };
}) {
  const reference = (searchParams?.reference ?? searchParams?.trxref ?? "").trim();
  let outcome: Outcome = "missing_reference";
  if (REFERENCE_RE.test(reference)) {
    outcome = await checkPayment(reference).catch((err) => {
      secureLog("error", "payment-return", "check_failed", {
        reference,
        error: err instanceof Error ? err.message : String(err),
      });
      return "unconfirmed" as const;
    });
  }

  return (
    <div className="min-h-screen bg-white">
      <header className="border-b border-neutral-200 px-4 py-4">
        <div className="mx-auto max-w-2xl font-display text-lg font-bold tracking-tight text-brand">
          DigitalSkillX
        </div>
      </header>

      <div className="mx-auto max-w-2xl px-4 py-14 sm:py-16">
        {outcome === "alert_only" ? (
          <>
            <p className="text-sm font-semibold text-brand">Payment confirmed</p>
            <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-neutral-950">
              You&apos;re in. We will reach out to get your setup started.
            </h1>
            <p className="mt-3 max-w-lg text-sm leading-relaxed text-neutral-600">
              We have confirmed your payment. This offer is set up for you by
              hand, so there is no course login to wait for. Keep an eye on
              your email and WhatsApp for the next step.
            </p>
          </>
        ) : outcome === "in" ? (
          <>
            <p className="text-sm font-semibold text-brand">Payment confirmed</p>
            <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-neutral-950">
              You&apos;re in. Check your email for your access details.
            </h1>
            <p className="mt-3 max-w-lg text-sm leading-relaxed text-neutral-600">
              We have confirmed your payment and set up your access. Your login
              details are in the email we just sent you. If you do not see it in
              a few minutes, check your spam or promotions folder.
            </p>
          </>
        ) : (
          <>
            <p className="text-sm font-semibold text-brand">Payment check</p>
            <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-neutral-950">
              We could not confirm this payment yet.
            </h1>
            <p className="mt-3 max-w-lg text-sm leading-relaxed text-neutral-600">
              {outcome === "missing_reference"
                ? "This page needs the payment reference from your checkout link. If you just paid, check your email for your access details first."
                : "If you just paid, give it a few minutes and check your email for your access details. Our system also re-checks every payment automatically, so access is granted even if this page could not confirm it."}{" "}
              Still stuck? Email{" "}
              <a className="font-medium text-brand underline" href="mailto:support@digitalskillx.com">
                support@digitalskillx.com
              </a>{" "}
              with your payment reference.
            </p>
          </>
        )}

        <div className="mt-10 flex flex-wrap gap-3">
          <Link
            href="/dashboard"
            className="inline-flex h-12 min-h-[48px] items-center justify-center bg-brand px-6 text-sm font-semibold text-white hover:bg-brand-700"
          >
            Go to dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
