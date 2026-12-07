import { NextResponse, type NextRequest } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { getBachsWebhookSecret } from "@/lib/env-bachs";
import {
  bachsEventAlreadySeen,
  parseBachsEvent,
  verifyBachsWebhookSignature,
} from "@/lib/payments/bachs-core";
import { completePaidCheckout } from "@/lib/guest-checkout";
import { trackNativeCoursePurchase } from "@/lib/native-purchase-tracking";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { secureLog } from "@/lib/secure-log";
import type { Json } from "@/types/database";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Bachs webhook endpoint — registered in the Bachs dashboard as
 * https://www.digitalskillx.com/api/webhooks/bachs (a distinct endpoint on
 * digitalskillx.com; it is NOT routed through any third-party backend).
 *
 * Events: checkout.completed, collection.succeeded (fulfilment);
 * everything else is acknowledged and ignored. Delivery is at-least-once:
 * event ids are recorded on the transaction and duplicates are acked
 * without re-fulfilling; the shared fulfilment core is itself idempotent.
 * Fulfilment NEVER trusts the webhook payload's amount — completePaidCheckout
 * re-verifies with the Bachs API server-side before enrolling.
 */
export async function POST(request: NextRequest) {
  await bootstrapRuntimeSecrets();

  const limited = await rateLimitedResponse(request, "webhooks-bachs", 200);
  if (limited) return limited;

  const rawBody = await request.text();

  const webhookSecret = await getBachsWebhookSecret();
  if (!webhookSecret) {
    secureLog("error", "webhooks/bachs", "webhook secret not configured");
    return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });
  }

  const signatureOk = verifyBachsWebhookSignature({
    rawBody,
    signatureV2Header: request.headers.get("x-bachs-signature-v2"),
    legacySignatureHeader: request.headers.get("x-bachs-signature"),
    secret: webhookSecret,
  });
  if (!signatureOk) {
    secureLog("warn", "webhooks/bachs", "invalid signature");
    Sentry.captureMessage("Bachs webhook: invalid signature", { level: "warning" });
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const event = parseBachsEvent(rawBody);
  if (!event) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  if (event.kind !== "success") {
    return NextResponse.json({ received: true });
  }

  const admin = await createAdminClientAsync();

  // Resolve OUR transaction: by merchant reference when the payload carries
  // it, else by the Bachs checkout session id stored at initialize time.
  let reference = event.reference;
  if (!reference && event.checkoutId) {
    const { data: bySession } = await admin
      .from("transactions")
      .select("reference")
      .eq("provider", "bachs")
      .eq("provider_data->>bachs_checkout_id", event.checkoutId)
      .maybeSingle();
    reference = bySession?.reference ?? null;
  }
  if (!reference) {
    // A signed, valid event we cannot map to a transaction (e.g. a payment
    // created outside DigitalSkillX checkout). Ack so Bachs stops retrying;
    // it is visible in logs for manual review.
    secureLog("warn", "webhooks/bachs", "unmapped event", {
      eventId: event.id,
      type: event.type,
    });
    return NextResponse.json({ received: true, ignored: true });
  }

  const { data: tx } = await admin
    .from("transactions")
    .select("status, provider, provider_data, course_id")
    .eq("reference", reference)
    .maybeSingle();

  if (!tx || tx.provider !== "bachs") {
    return NextResponse.json({ received: true, ignored: true });
  }

  // Event-id dedupe (at-least-once delivery).
  const dedupe = bachsEventAlreadySeen(tx.provider_data, event.id);
  if (dedupe.seen) {
    return NextResponse.json({ received: true, duplicate: true });
  }
  const dataObj =
    tx.provider_data && typeof tx.provider_data === "object"
      ? (tx.provider_data as Record<string, unknown>)
      : {};
  await admin
    .from("transactions")
    .update({
      provider_data: {
        ...dataObj,
        bachs_webhook_event_ids: dedupe.nextIds,
        ...(event.paymentId ? { bachs_payment_id: event.paymentId } : {}),
        ...(event.checkoutId ? { bachs_checkout_id: event.checkoutId } : {}),
      } as unknown as Json,
    })
    .eq("reference", reference);

  if (tx.status === "success") {
    // Already fulfilled (confirm route or an earlier delivery won the race):
    // completePaidCheckout repairs enrolment if needed and no-ops otherwise.
    const repair = await completePaidCheckout(reference);
    if (repair.ok) {
      await trackNativeCoursePurchase({ admin, reference });
      return NextResponse.json({ received: true, alreadyFulfilled: true });
    }
    return NextResponse.json({ received: true, alreadyFulfilled: true });
  }

  if (tx.status === "failed") {
    return NextResponse.json({ received: true, ignored: true });
  }

  const result = await completePaidCheckout(reference);

  if (!result.ok) {
    secureLog("error", "webhooks/bachs", "fulfillment failed", {
      reference,
      status: result.status,
      error: result.error,
    });
    Sentry.captureMessage("Bachs webhook: fulfillment failed", {
      level: "error",
      extra: { reference, error: result.error, status: result.status },
    });
    const statusCode = Number(result.status);
    const permanent =
      ("permanent" in result && Boolean(result.permanent)) ||
      statusCode === 404 ||
      statusCode === 422;
    if (permanent) {
      // Hopeless cases (amount/course mismatch, missing buyer email): ack so
      // Bachs does not retry forever; the row stays visible for support.
      return NextResponse.json({ received: true, error: result.error });
    }
    // Transient (payment still processing / Bachs verify unavailable):
    // non-2xx so Bachs retries delivery.
    return NextResponse.json({ error: result.error }, { status: statusCode });
  }

  // Meta Purchase parity with the native Paystack path (catalog courses
  // only; no-op otherwise, recorded once per reference).
  await trackNativeCoursePurchase({
    admin,
    reference,
    customerEmail: result.buyerEmail ?? null,
  });

  return NextResponse.json({ received: true });
}
