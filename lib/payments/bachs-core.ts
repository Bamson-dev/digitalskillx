import { createHmac, randomUUID, timingSafeEqual } from "crypto";

/**
 * Bachs webhook / payload primitives — pure helpers, safe to import from
 * tests. Verified against docs.bachs.io (2026-12-07):
 *
 * - Webhooks are HMAC-SHA256 signed. Preferred header
 *   `X-Bachs-Signature-V2: t={timestamp},v1={signature}` where the signature
 *   is the hex HMAC-SHA256 of "{timestamp}.{raw_body}" keyed by the webhook
 *   endpoint's secret. Reject timestamps older than 300 seconds.
 * - A legacy `X-Bachs-Signature` header (plain hex HMAC-SHA256 of the raw
 *   body) may also be sent; it is accepted only as a fallback.
 * - Envelope: { id: "evt_...", type, created_at, organization_id, data }.
 *   Delivery is at-least-once — consumers must dedupe by event id.
 * - Fulfilment-relevant event types: `checkout.completed`,
 *   `collection.succeeded`.
 *
 * AMOUNT UNIT ASSUMPTION (MUST-VERIFY before live use):
 * The Bachs checkout API takes amounts in MAJOR units (e.g. USD 50.00)
 * in `pricing.amount` and each line item's `amount`, per the docs example.
 * DigitalSkillX stores amounts in minor units (cents for USD, kobo for
 * NGN). The conversions below pin that assumption; the certification suite
 * asserts it explicitly, and it must be confirmed against a real sandbox
 * checkout session before the gateway is enabled in production.
 *
 * GATEWAY ROLES (user clarification, 2026-12-07): gateways are chosen by
 * CURRENCY, never offered as alternatives for the same currency.
 * Paystack = NGN (naira) payments only. Bachs = USD (dollar) payments
 * only, priced from the course's own `price_usd` — an independent stored
 * price, NOT an exchange-rate conversion of `price_ngn`. Nothing in this
 * codebase may derive a USD amount from a naira amount.
 */

export const BACHS_SIGNATURE_TOLERANCE_SECONDS = 300;

export function generateBachsReference(): string {
  return `bachs_${randomUUID().replace(/-/g, "")}`;
}

/** Minor units (cents/kobo) → Bachs major units. See unit assumption above. */
export function bachsMinorToMajor(amountMinor: number): number {
  return Math.round(amountMinor) / 100;
}

/** Bachs major units → minor units (cents/kobo). See unit assumption above. */
export function bachsMajorToMinor(amountMajor: number): number {
  return Math.round(amountMajor * 100);
}

/** Bachs payment corridors offered for a USD checkout session (docs.bachs.io). */
export const BACHS_USD_CURRENCY_OPTIONS = ["USD_CARD"] as const;

export type GatewayRoute =
  | { ok: true; provider: "paystack"; currency: "NGN" }
  | { ok: true; provider: "bachs"; currency: "USD"; amountMinor: number }
  | { ok: false; status: number; error: string };

/**
 * Decide which gateway a native course checkout must use. The CURRENCY
 * decides — there is no same-currency provider choice:
 *
 * - NGN → Paystack (the historical flow, unchanged).
 * - USD → Bachs, charged at the course's stored `price_usd` exactly as-is
 *   (converted only to minor units; never derived from `price_ngn`).
 *
 * Mismatched combinations are rejected explicitly rather than silently
 * re-routed: `provider: "bachs"` with NGN, and USD asked of Paystack,
 * both fail with 400. A USD purchase requires `price_usd > 0` (a course
 * with no dollar price simply has no USD offer) and a configured Bachs
 * gateway (otherwise 503, telling the buyer Naira still works).
 */
export function resolveGatewayRoute(params: {
  provider?: string | null;
  currency?: string | null;
  priceUsd: number;
  bachsConfigured: boolean;
}): GatewayRoute {
  const provider = params.provider ?? undefined;
  if (provider !== undefined && provider !== "paystack" && provider !== "bachs") {
    return { ok: false, status: 400, error: "Unknown payment provider." };
  }
  const currency = params.currency === "USD" ? "USD" : "NGN";

  if (provider === "bachs" && currency !== "USD") {
    return {
      ok: false,
      status: 400,
      error:
        "Bachs handles dollar (USD) payments only. Pay in Naira with Paystack, or choose USD to pay by dollar card.",
    };
  }

  if (currency === "USD") {
    if (provider === "paystack") {
      return {
        ok: false,
        status: 400,
        error:
          "Paystack handles Naira (NGN) payments only. Dollar (USD) payments are processed by Bachs.",
      };
    }
    if (!(Number(params.priceUsd) > 0)) {
      return {
        ok: false,
        status: 400,
        error: "This course is not available for purchase in USD.",
      };
    }
    if (!params.bachsConfigured) {
      return {
        ok: false,
        status: 503,
        error: "Dollar payment is not available right now. You can pay in Naira instead.",
      };
    }
    return {
      ok: true,
      provider: "bachs",
      currency: "USD",
      amountMinor: bachsMajorToMinor(Number(params.priceUsd)),
    };
  }

  return { ok: true, provider: "paystack", currency: "NGN" };
}

/**
 * The shared fulfilment guard, in pure form so it can be certified
 * offline: a verified payment fulfils a transaction only when the amount
 * (minor units) AND the currency match the transaction row exactly. For
 * Bachs rows that means currency "USD" and the recorded USD amount (the
 * course's `price_usd` at initialize time) — an NGN-denominated or
 * wrong-amount verification can never fulfil a USD transaction.
 */
export function amountCurrencyMatches(params: {
  verifiedAmountMinor: number;
  verifiedCurrency: string | null | undefined;
  txAmount: number;
  txCurrency: string | null | undefined;
}): boolean {
  return (
    params.verifiedAmountMinor === params.txAmount &&
    String(params.verifiedCurrency ?? "").toUpperCase() ===
      String(params.txCurrency ?? "").toUpperCase()
  );
}

function timingSafeHexEqual(expectedHex: string, receivedHex: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(receivedHex)) return false;
  const a = Buffer.from(expectedHex.toLowerCase(), "utf8");
  const b = Buffer.from(receivedHex.toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function parseBachsSignatureV2(
  header: string | null | undefined,
): { timestamp: number; signature: string } | null {
  if (!header) return null;
  let timestamp: number | null = null;
  let signature: string | null = null;
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") {
      const n = Number(value);
      if (Number.isFinite(n)) timestamp = n;
    } else if (key === "v1") {
      signature = value;
    }
  }
  if (timestamp === null || !signature) return null;
  return { timestamp, signature };
}

/**
 * Verify a Bachs webhook signature. Prefers the V2 header (with the 300s
 * replay window); falls back to the legacy header when V2 is absent.
 * Returns false for missing/malformed headers, stale timestamps, and any
 * signature mismatch. Verification runs against the exact raw body bytes.
 */
export function verifyBachsWebhookSignature(params: {
  rawBody: string;
  signatureV2Header: string | null | undefined;
  legacySignatureHeader: string | null | undefined;
  secret: string;
  /** Unix seconds; injectable for tests. Defaults to now. */
  nowSeconds?: number;
}): boolean {
  const { rawBody, secret } = params;
  if (!secret) return false;

  const v2 = parseBachsSignatureV2(params.signatureV2Header);
  if (v2) {
    const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (Math.abs(now - v2.timestamp) > BACHS_SIGNATURE_TOLERANCE_SECONDS) return false;
    const expected = createHmac("sha256", secret)
      .update(`${v2.timestamp}.${rawBody}`, "utf8")
      .digest("hex");
    return timingSafeHexEqual(expected, v2.signature);
  }

  const legacy = params.legacySignatureHeader?.trim();
  if (legacy) {
    const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    return timingSafeHexEqual(expected, legacy.replace(/^sha256=/i, ""));
  }

  return false;
}

export type BachsEventKind = "success" | "other";

export type BachsEvent = {
  id: string | null;
  type: string;
  kind: BachsEventKind;
  /** Our merchant reference, when the payload carries one. */
  reference: string | null;
  /** Bachs checkout session id (chk_...), when identifiable. */
  checkoutId: string | null;
  /** Bachs payment id, when identifiable. */
  paymentId: string | null;
  data: Record<string, unknown>;
};

const SUCCESS_EVENT_TYPES = new Set(["checkout.completed", "collection.succeeded"]);

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Parse a Bachs webhook envelope. Returns null when the body is not an event. */
export function parseBachsEvent(rawBody: string): BachsEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const root = parsed as Record<string, unknown>;
  const type = str(root.type);
  if (!type) return null;

  const data = obj(root.data);
  const checkout = obj(data.checkout);
  const dataId = str(data.id);

  const reference =
    str(data.reference) || str(checkout.reference) || null;
  const checkoutId =
    str(data.checkout_id) ||
    str(checkout.id) ||
    (dataId.startsWith("chk_") ? dataId : null);
  const paymentId =
    str(data.payment_id) || (dataId && !dataId.startsWith("chk_") ? dataId : null);

  return {
    id: str(root.id) || null,
    type,
    kind: SUCCESS_EVENT_TYPES.has(type) ? "success" : "other",
    reference,
    checkoutId,
    paymentId,
    data,
  };
}

/** Map a Bachs checkout-session / payment status onto our three-state model. */
export function mapBachsStatus(raw: unknown): "success" | "failed" | "pending" {
  const s = str(raw).toLowerCase();
  if (["completed", "succeeded", "success", "successful", "paid"].includes(s)) return "success";
  if (["failed", "cancelled", "canceled", "expired", "declined", "voided"].includes(s)) {
    return "failed";
  }
  return "pending";
}

/**
 * Event-id dedupe helper for provider_data: returns true when this event id
 * was already recorded (duplicate delivery), otherwise returns the updated
 * id list (capped) to persist. Pure — the caller writes it back.
 */
export function bachsEventAlreadySeen(
  providerData: unknown,
  eventId: string | null,
): { seen: boolean; nextIds: string[] } {
  const data = obj(providerData);
  const existing = Array.isArray(data.bachs_webhook_event_ids)
    ? (data.bachs_webhook_event_ids as unknown[]).filter(
        (v): v is string => typeof v === "string",
      )
    : [];
  if (!eventId) return { seen: false, nextIds: existing };
  if (existing.includes(eventId)) return { seen: true, nextIds: existing };
  return { seen: false, nextIds: [...existing, eventId].slice(-50) };
}
