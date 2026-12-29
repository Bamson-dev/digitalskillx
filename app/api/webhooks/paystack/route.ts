import { recoveryOnChargeHint, recoveryOnPaymentSucceeded } from "@/lib/payment-recovery/hooks";
import { NextResponse, type NextRequest } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { verifyTransaction, verifyWebhookSignature } from "@/lib/paystack";
import { completePaidCheckout, readPendingCheckoutDetails } from "@/lib/guest-checkout";
import { fulfillPaystackExternalCharge } from "@/lib/paystack-external-fulfillment";
import {
  type PaystackChargePayload,
  readExternalPaystackData,
  identifyPaystackExternalProduct,
  configuredExternalCourseId,
} from "@/lib/paystack-external-products";
import { isLeadthurHandoffRequest } from "@/lib/leadthur-handoff";
import { handleLeadthurHandoffRequest } from "@/lib/leadthur-handoff-handler";
import {
  forwardPaystackWebhookToLeadthur,
  isForwardedPaystackWebhook,
  isLeadthurWebhookForwardConfigured,
} from "@/lib/leadthur-webhook-forward";
import { ensurePurchaseEnrollment } from "@/lib/purchase";
import { trackNativeCoursePurchase } from "@/lib/native-purchase-tracking";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { captureSavedAuthorization } from "@/lib/funnel/server";
import { secureLog } from "@/lib/secure-log";
import type { Json } from "@/types/database";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type AdminClient = Awaited<ReturnType<typeof createAdminClientAsync>>;

/**
 * Save the reusable card authorization for a native DigitalSkillX
 * checkout payment. captureSavedAuthorization re-verifies the payment
 * with Paystack and only saves a verified successful, reusable card
 * authorization (transfer/USSD skipped), idempotently per student.
 * Never throws into the webhook response: outcomes are logged inside.
 */
async function captureNativeSavedAuthorization(
  admin: AdminClient,
  reference: string,
  studentIdHint: string | null,
  emailHint: string | null,
): Promise<void> {
  try {
    let studentId = studentIdHint;
    let email = (emailHint ?? "").trim().toLowerCase();
    if (!studentId) {
      const { data: tx } = await admin
        .from("transactions")
        .select("student_id")
        .eq("reference", reference)
        .maybeSingle();
      studentId = tx?.student_id ?? null;
    }
    if (!studentId && email) {
      const { data: prof } = await admin
        .from("profiles")
        .select("id")
        .ilike("email", email)
        .maybeSingle();
      studentId = prof?.id ?? null;
    }
    if (studentId && !email) {
      const { data: prof } = await admin
        .from("profiles")
        .select("email")
        .eq("id", studentId)
        .maybeSingle();
      email = (prof?.email ?? "").trim().toLowerCase();
    }
    await captureSavedAuthorization(admin, reference, studentId, email);
  } catch (err) {
    secureLog("error", "webhooks/paystack", "saved authorization capture failed", {
      reference,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Health probe for the access-safety scheduler's 10-minute webhook check
 * (and any external uptime monitor). Cheap and unauthenticated: it only
 * proves this endpoint is reachable and whether LeadThur forwarding is
 * configured. It never touches the database or Paystack.
 */
export async function GET() {
  return NextResponse.json({
    ok: true,
    service: "paystack-webhook",
    leadthurForwardConfigured: isLeadthurWebhookForwardConfigured(),
    timestamp: new Date().toISOString(),
  });
}

/**
 * The single Paystack webhook endpoint for both brands on 207. A genuine
 * Paystack delivery (valid HMAC, not a LeadThur handoff, not already
 * forwarded) is forwarded raw to LeadThur in parallel with
 * DigitalSkillX's own handling below, so neither brand waits on the
 * other. If forwarding is configured and LeadThur does not accept the
 * event, the answer is 502 (unless DigitalSkillX handling already
 * failed) so Paystack redelivers; both sides are idempotent, so
 * redelivery can only complete the missing half.
 */
export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-paystack-signature");

  let forward: ReturnType<typeof forwardPaystackWebhookToLeadthur> | null = null;
  if (
    signature &&
    !isLeadthurHandoffRequest(request.headers) &&
    !isForwardedPaystackWebhook(request.headers) &&
    isLeadthurWebhookForwardConfigured()
  ) {
    await bootstrapRuntimeSecrets();
    // Only a signature-verified event is relayed: this endpoint must
    // never become an open relay into LeadThur's internal address.
    if (await verifyWebhookSignature(rawBody, signature)) {
      let eventName: string | null = null;
      let reference: string | null = null;
      try {
        const parsed = JSON.parse(rawBody) as {
          event?: unknown;
          data?: { reference?: unknown };
        };
        eventName = typeof parsed.event === "string" ? parsed.event : null;
        reference = typeof parsed.data?.reference === "string" ? parsed.data.reference : null;
      } catch {
        // Unparseable bodies are rejected by the handler below; the raw
        // bytes are still LeadThur's to judge with its own parser.
      }
      forward = forwardPaystackWebhookToLeadthur({
        rawBody,
        signature,
        event: eventName,
        reference,
      });
    }
  }

  const response = await handlePaystackPost(request, rawBody);
  if (forward) {
    const forwarded = await forward;
    if (!forwarded.ok && response.ok) {
      secureLog("error", "webhooks/paystack", "leadthur_forward_failed_redelivery_requested", {
        status: forwarded.status,
        error: forwarded.error,
      });
      return NextResponse.json(
        { error: "LeadThur webhook forward failed; redeliver" },
        { status: 502 },
      );
    }
  }
  return response;
}

async function handlePaystackPost(request: NextRequest, rawBody: string) {
  await bootstrapRuntimeSecrets();

  const limited = await rateLimitedResponse(request, "webhooks-paystack", 200);
  if (limited) return limited;

  const admin = await createAdminClientAsync();

  if (isLeadthurHandoffRequest(request.headers)) {
    return handleLeadthurHandoffRequest({
      rawBody,
      headers: request.headers,
      admin,
    });
  }

  const signature = request.headers.get("x-paystack-signature");

  if (!(await verifyWebhookSignature(rawBody, signature))) {
    secureLog("warn", "webhooks/paystack", "invalid signature");
    Sentry.captureMessage("Paystack webhook: invalid signature", { level: "warning" });
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let event: {
    event: string;
    data: PaystackChargePayload & { reference?: string; status?: string; metadata?: Record<string, string> };
  };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  const reference = event.data?.reference;

  if (event.event === "charge.failed" || event.event === "charge.abandoned") {
    if (reference) {
      // Hint only: payment recovery re-verifies with Paystack before acting.
      await recoveryOnChargeHint(admin, reference);
      await admin
        .from("transactions")
        .update({ status: "failed" })
        .eq("reference", reference)
        .eq("status", "pending");
    }
    return NextResponse.json({ received: true });
  }

  if (event.event !== "charge.success") {
    return NextResponse.json({ received: true });
  }

  if (!reference) {
    return NextResponse.json({ received: true });
  }

  const { data: txBefore } = await admin
    .from("transactions")
    .select("status, paystack_data, student_id, course_id")
    .eq("reference", reference)
    .maybeSingle();

  if (!txBefore || readExternalPaystackData(txBefore.paystack_data)) {
    // Prefer live verify; if Contabo→Paystack times out, fall back to signed webhook payload.
    const verifiedLive = await verifyTransaction(reference, admin);
    const webhookFallback =
      event.data?.status === "success" && typeof event.data.amount === "number"
        ? {
            reference,
            status: "success" as const,
            amount: event.data.amount,
            currency: String(event.data.currency ?? "NGN"),
            metadata: (event.data.metadata as Record<string, string>) ?? {},
            customer: event.data.customer,
            page: event.data.page ?? null,
            plan: event.data.plan ?? null,
          }
        : null;

    const external = await fulfillPaystackExternalCharge({
      reference,
      webhookEvent: event.event,
      webhookData: event.data,
      verifiedOverride: verifiedLive ?? webhookFallback,
      admin,
    });
    if (external.handled) {
      if (!external.ok) {
        secureLog("error", "webhooks/paystack", "external fulfillment failed", {
          reference,
          error: external.error,
        });
        if (external.permanent || external.status === 200) {
          return NextResponse.json({ received: true, error: external.error });
        }
        return NextResponse.json({ error: external.error }, { status: external.status });
      }
      if ("alertOnly" in external && external.alertOnly) {
        // Alert-only sale (Done-For-You Business): recorded + owner
        // alerted for manual fulfilment. No enrolment, no payment
        // recovery, no saved-card capture.
        return NextResponse.json({
          received: true,
          external: true,
          alertOnly: true,
          productKey: external.productKey,
        });
      }
      // A Payment Page buyer may complete a second transaction after an earlier
      // failed/abandoned attempt. Close the matching recovery group by reference or
      // by the verified customer+catalog product, so no reminder follows a new payment.
      const identityRow = verifiedLive ?? webhookFallback;
      const externalProduct = identityRow
        ? identifyPaystackExternalProduct({ verified: identityRow, webhookData: event.data })
        : null;
      const buyerEmail = String(identityRow?.customer?.email ?? event.data?.customer?.email ?? "")
        .trim()
        .toLowerCase();
      if (externalProduct && buyerEmail) {
        await recoveryOnPaymentSucceeded(admin, reference, {
          email: buyerEmail,
          courseId: configuredExternalCourseId(externalProduct),
          amountKobo: Number(identityRow?.amount ?? event.data?.amount ?? 0),
        });
      } else {
        await recoveryOnPaymentSucceeded(admin, reference);
      }
      if (buyerEmail) {
        const { data: prof } = await admin.from("profiles").select("id").ilike("email", buyerEmail).maybeSingle();
        if (prof?.id) await captureSavedAuthorization(admin, reference, prof.id, buyerEmail);
      }
      return NextResponse.json({
        received: true,
        external: true,
        alreadyFulfilled: external.alreadyFulfilled ?? false,
      });
    }
    if (!txBefore) {
      return NextResponse.json({ received: true, ignored: true });
    }
  }

  if (txBefore?.status === "success") {
    if (txBefore.student_id && txBefore.course_id) {
      try {
        await ensurePurchaseEnrollment({
          studentId: txBefore.student_id,
          courseId: txBefore.course_id,
        });
      } catch (err) {
        console.error("[webhooks/paystack] enrollment repair", reference, err);
      }
    }
    // A verified successful payment owes Meta its Purchase event even when the
    // student and enrolment already existed. No-op for non-catalog courses and
    // for transactions whose event Meta already accepted.
    await trackNativeCoursePurchase({
      admin,
      reference,
      customerEmail: event.data?.customer?.email ?? null,
      customerPhone: event.data?.customer?.phone ?? null,
      clientIpAddress: event.data?.ip_address ?? null,
    });
    await recoveryOnPaymentSucceeded(admin, reference);
    // Native checkout retry: still save the reusable card authorization
    // (re-verified, idempotent) so a first delivery that fulfilled via
    // another path does not lose it.
    await captureNativeSavedAuthorization(
      admin,
      reference,
      txBefore.student_id ?? null,
      event.data?.customer?.email ?? null,
    );
    return NextResponse.json({ received: true, alreadyFulfilled: true });
  }

  const pendingCheckout = readPendingCheckoutDetails(txBefore?.paystack_data);
  await admin
    .from("transactions")
    .update({
      paystack_data: {
        ...(event.data as Record<string, unknown>),
        ...(pendingCheckout.checkout_email
          ? { checkout_email: pendingCheckout.checkout_email }
          : {}),
        ...(pendingCheckout.checkout_full_name
          ? { checkout_full_name: pendingCheckout.checkout_full_name }
          : {}),
      } as unknown as Json,
    })
    .eq("reference", reference);

  const result = await completePaidCheckout(reference);

  if (!result.ok) {
    secureLog("error", "webhooks/paystack", "fulfillment failed", {
      reference,
      status: result.status,
      error: result.error,
    });
    Sentry.captureMessage("Paystack webhook: fulfillment failed", {
      level: "error",
      extra: { reference, error: result.error, status: result.status },
    });
    const statusCode = Number(result.status);
    const permanent =
      ("permanent" in result && Boolean(result.permanent)) ||
      statusCode === 404 ||
      statusCode === 422;
    if (permanent) {
      return NextResponse.json({ received: true, error: result.error });
    }
    return NextResponse.json({ error: result.error }, { status: statusCode });
  }

  // Native checkout fulfilment never passes through the external Payment Page
  // tracking path, so fire the Meta Purchase here for catalog courses.
  await trackNativeCoursePurchase({
    admin,
    reference,
    customerEmail: result.buyerEmail ?? event.data?.customer?.email ?? null,
    customerPhone: event.data?.customer?.phone ?? null,
    clientIpAddress: event.data?.ip_address ?? null,
  });

  // Close any open payment recovery for this order and stop its reminders.
  await recoveryOnPaymentSucceeded(admin, reference, {
    email: pendingCheckout.checkout_email ?? null,
    courseId: txBefore?.course_id ?? null,
    amountKobo: typeof event.data?.amount === "number" ? event.data.amount : 0,
  });

  // Native DSX checkout: save the reusable card authorization from this
  // verified successful payment for a later one-click offer. One-click
  // itself stays OFF behind its own setting; capture never charges.
  await captureNativeSavedAuthorization(
    admin,
    reference,
    txBefore?.student_id ?? null,
    result.buyerEmail ?? pendingCheckout.checkout_email ?? event.data?.customer?.email ?? null,
  );
  return NextResponse.json({ received: true });
}
