/**
 * Bachs webhook processing with injected side effects, so signed
 * documented-shape payloads can be driven through the real handler
 * offline (no test payment is possible — the first real payload comes
 * from the first real customer). The Next.js route
 * (app/api/webhooks/bachs/route.ts) is a thin wrapper wiring production
 * deps; all decisions live here.
 *
 * Routing:
 * - checkout.expired → payment-recovery registration (USD group).
 * - Success events that map to a pre-existing native-checkout
 *   transaction (our merchant reference, or the checkout id stored at
 *   initialize time) → the shared completePaidCheckout core, unchanged.
 * - Every other success event → payment-link external fulfilment
 *   (fail-closed identification, held records for anything unverifiable).
 *   Nothing signed and paid is ever acked-and-dropped.
 */
import {
  bachsEventAlreadySeen,
  parseBachsEvent,
  verifyBachsWebhookSignature,
  type BachsEvent,
} from "./bachs-core";
import type { BachsExternalResult } from "./bachs-external-fulfillment";
import type { BachsAlertInput } from "./bachs-alerts";

export type BachsWebhookDeps = {
  db: { from(table: string): any };
  webhookSecret: string | null | undefined;
  nowSeconds?: () => number;
  completePaidCheckout: (reference: string) => Promise<
    | { ok: true; buyerEmail?: string | null }
    | { ok: false; error: string; status: number; permanent?: boolean }
  >;
  trackNativePurchase: (reference: string, customerEmail?: string | null) => Promise<void>;
  fulfilExternal: (params: {
    event: BachsEvent;
    rawEvent: unknown;
  }) => Promise<BachsExternalResult>;
  registerExpired: (params: {
    event: BachsEvent;
    rawEvent: unknown;
  }) => Promise<{ ok: boolean; retryable?: boolean; reason?: string }>;
  log: (level: "info" | "warn" | "error", event: string, fields: Record<string, unknown>) => void;
  /** Owner email alert (held / webhook failure / enrolment failure). Optional in tests. */
  alert?: (input: BachsAlertInput) => Promise<void>;
};

export type BachsWebhookResponse = { status: number; body: Record<string, unknown> };

export async function handleBachsWebhook(
  deps: BachsWebhookDeps,
  params: {
    rawBody: string;
    signatureV2Header: string | null | undefined;
    legacySignatureHeader: string | null | undefined;
    timestampHeader?: string | null | undefined;
  },
): Promise<BachsWebhookResponse> {
  if (!deps.webhookSecret) {
    deps.log("error", "webhook_secret_not_configured", {});
    await deps.alert?.({ kind: "webhook_failure", reason: "webhook_secret_not_configured" });
    return { status: 503, body: { error: "Webhook not configured" } };
  }

  const signatureOk = verifyBachsWebhookSignature({
    rawBody: params.rawBody,
    signatureV2Header: params.signatureV2Header,
    legacySignatureHeader: params.legacySignatureHeader,
    timestampHeader: params.timestampHeader,
    secret: deps.webhookSecret,
    nowSeconds: deps.nowSeconds?.(),
  });
  if (!signatureOk) {
    deps.log("warn", "invalid_signature", {});
    await deps.alert?.({ kind: "webhook_failure", reason: "invalid_signature" });
    return { status: 401, body: { error: "Invalid signature" } };
  }

  const event = parseBachsEvent(params.rawBody);
  if (!event) {
    await deps.alert?.({ kind: "webhook_failure", reason: "invalid_payload" });
    return { status: 400, body: { error: "Invalid payload" } };
  }

  let rawEvent: unknown = null;
  try {
    rawEvent = JSON.parse(params.rawBody);
  } catch {
    rawEvent = null;
  }

  if (event.kind === "expired") {
    const result = await deps.registerExpired({ event, rawEvent });
    if (!result.ok && result.retryable) {
      await deps.alert?.({
        kind: "webhook_failure",
        reason: result.reason ?? "expired_registration_failed",
        reference: event.checkoutId,
        customerEmail: event.customerEmail,
      });
      return { status: 503, body: { error: result.reason ?? "expired_registration_failed" } };
    }
    return { status: 200, body: { received: true, expired: true, reason: result.reason ?? null } };
  }

  if (event.type.startsWith("refund.")) {
    // Refunds never remove access automatically; stamp for 07:00 report.
    let tx: any = null;
    if (event.reference) tx = (await deps.db.from("transactions").select("reference,provider_data").eq("reference", event.reference).maybeSingle()).data;
    if (!tx && event.paymentId) tx = (await deps.db.from("transactions").select("reference,provider_data").eq("provider", "bachs").eq("provider_data->>bachs_payment_id", event.paymentId).maybeSingle()).data;
    if (tx) {
      const pd = tx.provider_data && typeof tx.provider_data === "object" ? tx.provider_data : {};
      await deps.db.from("transactions").update({ provider_data: { ...pd, bachs_refund: { id: event.id, amount: event.amountMinor != null ? event.amountMinor / 100 : null, currency: event.currency ?? "USD", status: event.status, event_type: event.type, at: new Date().toISOString() } } }).eq("reference", tx.reference);
    }
    deps.log("warn", "refund_recorded_access_kept", { reference: tx?.reference ?? event.reference, type: event.type });
    return { status: 200, body: { received: true, refund: true, accessKept: true } };
  }
  if (event.kind !== "success") {
    return { status: 200, body: { received: true } };
  }

  // Native-checkout mapping: our merchant reference, else the checkout
  // id stored at initialize time. An external payment-link row uses the
  // checkout id AS its reference, so it never matches the native path.
  let nativeReference: string | null = null;
  if (event.reference) {
    const { data: byRef } = await deps.db
      .from("transactions")
      .select("reference, provider")
      .eq("reference", event.reference)
      .maybeSingle();
    if (byRef?.provider === "bachs") nativeReference = byRef.reference;
  }
  if (!nativeReference && event.checkoutId) {
    const { data: bySession } = await deps.db
      .from("transactions")
      .select("reference, provider")
      .eq("provider", "bachs")
      .eq("provider_data->>bachs_checkout_id", event.checkoutId)
      .maybeSingle();
    if (bySession && bySession.reference !== event.checkoutId) {
      nativeReference = bySession.reference;
    }
  }

  if (!nativeReference) {
    const result = await deps.fulfilExternal({ event, rawEvent });
    if (result.ok) {
      return {
        status: 200,
        body: {
          received: true,
          external: true,
          reference: result.reference,
          ...("alreadyFulfilled" in result && result.alreadyFulfilled
            ? { alreadyFulfilled: true }
            : {}),
          ...("ignored" in result ? { ignored: result.ignored } : {}),
        },
      };
    }
    deps.log("warn", "external_held", {
      reference: result.reference,
      reason: result.reason,
      retryable: result.retryable,
    });
    await deps.alert?.({
      kind: result.reason === "fulfilment_error" ? "enrolment_failure" : "held",
      reason: result.reason,
      reference: result.reference,
      customerEmail: event.customerEmail,
    });
    if (result.retryable) {
      return { status: 503, body: { error: result.reason, held: true, reference: result.reference } };
    }
    // Held durably with the full payload: ack so Bachs stops retrying;
    // reconciliation/admin completes it from the held record.
    return {
      status: 200,
      body: { received: true, held: true, reason: result.reason, reference: result.reference },
    };
  }

  const reference = nativeReference;
  const { data: tx } = await deps.db
    .from("transactions")
    .select("status, provider, provider_data, course_id")
    .eq("reference", reference)
    .maybeSingle();
  if (!tx || tx.provider !== "bachs") {
    return { status: 200, body: { received: true, ignored: true } };
  }

  const dedupe = bachsEventAlreadySeen(tx.provider_data, event.id);
  if (dedupe.seen) return { status: 200, body: { received: true, duplicate: true } };
  const dataObj =
    tx.provider_data && typeof tx.provider_data === "object" && !Array.isArray(tx.provider_data)
      ? (tx.provider_data as Record<string, unknown>)
      : {};
  await deps.db
    .from("transactions")
    .update({
      provider_data: {
        ...dataObj,
        bachs_webhook_event_ids: dedupe.nextIds,
        ...(event.paymentId ? { bachs_payment_id: event.paymentId } : {}),
        ...(event.checkoutId ? { bachs_checkout_id: event.checkoutId } : {}),
      },
    })
    .eq("reference", reference);

  if (tx.status === "success") {
    const repair = await deps.completePaidCheckout(reference);
    if (repair.ok) await deps.trackNativePurchase(reference);
    return { status: 200, body: { received: true, alreadyFulfilled: true } };
  }
  if (tx.status === "failed") {
    return { status: 200, body: { received: true, ignored: true } };
  }

  const result = await deps.completePaidCheckout(reference);
  if (!result.ok) {
    deps.log("error", "native_fulfillment_failed", {
      reference,
      status: result.status,
      error: result.error,
    });
    await deps.alert?.({
      kind: "enrolment_failure",
      reason: "native_fulfillment_failed",
      reference,
      detail: result.error,
    });
    const permanent =
      Boolean(result.permanent) || result.status === 404 || result.status === 422;
    if (permanent) return { status: 200, body: { received: true, error: result.error } };
    return { status: result.status, body: { error: result.error } };
  }

  await deps.trackNativePurchase(reference, result.buyerEmail ?? null);
  return { status: 200, body: { received: true } };
}
