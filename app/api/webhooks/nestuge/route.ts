import { NextResponse, type NextRequest } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import {
  nestugeAmountAcceptable,
  parseNestugeEvent,
  verifyNestugeSignature,
} from "@/lib/nestuge";
import { fulfillNestugePurchase } from "@/lib/nestuge-fulfillment";
import { runtimeEnv } from "@/lib/runtime-env";
import { secureLog } from "@/lib/secure-log";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Nestuge order-completion webhook.
 *
 * Authenticity comes from the HMAC-SHA256 signature over the raw body
 * (X-Nestuge-Signature), keyed by NESTUGE_WEBHOOK_SECRET — the signing secret
 * Nestuge showed once when this endpoint was registered. Only
 * `transaction.succeeded` with status "successful" fulfils: account creation,
 * Masterclass enrolment, the monitored access email, and the Meta CAPI
 * Purchase ($19.99 USD, event_id = the Nestuge txref) all run inside
 * fulfillNestugePurchase, idempotently, so Nestuge's retries are safe.
 */
export async function POST(request: NextRequest) {
  await bootstrapRuntimeSecrets();

  const limited = await rateLimitedResponse(request, "webhooks-nestuge", 200);
  if (limited) return limited;

  const secret = runtimeEnv("NESTUGE_WEBHOOK_SECRET");
  if (!secret) {
    secureLog("error", "webhooks/nestuge", "secret_not_configured");
    return NextResponse.json({ error: "Webhook secret not configured" }, { status: 500 });
  }

  const rawBody = await request.text();
  const signature = request.headers.get("x-nestuge-signature");
  if (!verifyNestugeSignature(rawBody, signature, secret)) {
    secureLog("warn", "webhooks/nestuge", "invalid_signature");
    Sentry.captureMessage("Nestuge webhook: invalid signature", { level: "warning" });
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const event = parseNestugeEvent(rawBody);
  if (!event) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  if (event.type !== "transaction.succeeded") {
    secureLog("info", "webhooks/nestuge", "event_ignored", { type: event.type });
    return NextResponse.json({ received: true, ignored: event.type });
  }

  const tx = event.transaction;
  if (!tx || tx.status !== "successful") {
    secureLog("info", "webhooks/nestuge", "transaction_not_successful", {
      status: tx?.status ?? null,
    });
    return NextResponse.json({ received: true, ignored: "not_successful" });
  }

  if (!nestugeAmountAcceptable(tx.amount, tx.currency)) {
    secureLog("warn", "webhooks/nestuge", "amount_rejected", {
      txref: tx.txref,
      amount: tx.amount,
      currency: tx.currency,
    });
    return NextResponse.json({ error: "Amount does not match the product price" }, { status: 422 });
  }
  if (tx.currency !== "USD") {
    // Local-currency charge for the same fixed-price product — fulfil, but
    // keep the fact on record (the CAPI event still reports $19.99 USD).
    secureLog("info", "webhooks/nestuge", "non_usd_charge", {
      txref: tx.txref,
      amount: tx.amount,
      currency: tx.currency,
    });
  }

  const result = await fulfillNestugePurchase(tx);
  if (!result.ok) {
    secureLog(result.permanent ? "warn" : "error", "webhooks/nestuge", "fulfillment_failed", {
      txref: tx.txref,
      error: result.error,
      permanent: result.permanent,
    });
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  secureLog("info", "webhooks/nestuge", "fulfilled", {
    txref: tx.txref,
    alreadyFulfilled: Boolean(result.alreadyFulfilled),
  });
  return NextResponse.json({ received: true, fulfilled: true });
}
