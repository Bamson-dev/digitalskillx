import { createHmac, randomUUID, timingSafeEqual } from "crypto";

/**
 * Bachs webhook / payload primitives — pure helpers, safe to import from
 * tests. Verified against docs.bachs.io (2026-12-07, re-verified
 * 2026-12-10 for the international payment-link funnel):
 *
 * - Webhooks are HMAC-SHA256 signed. Preferred header
 *   `X-Bachs-Signature-V2: t={timestamp},v1={signature}` where the signature
 *   is the hex HMAC-SHA256 of "{timestamp}.{raw_body}" keyed by the webhook
 *   endpoint's secret. During secret rotation `v1=` repeats once per valid
 *   secret — accept if ANY matches. Reject timestamps older than 300
 *   seconds (the documented SDK default). The plain `X-Bachs-Signature`
 *   header carries the SAME digest, with the timestamp in
 *   `X-Bachs-Timestamp`.
 * - Envelope: { id: "evt_...", type, created_at, organization_id, data }.
 *   Delivery is at-least-once — consumers must dedupe by event id.
 * - Fulfilment-relevant event types: `checkout.completed`,
 *   `collection.succeeded`, `checkout.expired`.
 * - Amounts are DECIMAL STRINGS in MAJOR units everywhere ("19.99"),
 *   never minor units (docs.bachs.io/api-reference/api-standards).
 *   DigitalSkillX stores minor units (cents for USD, kobo for NGN), so
 *   every amount crossing the boundary is converted. No real payload has
 *   been observed yet (the owner cannot make a test payment), so the
 *   fulfilment guard stays diagnostic: an amount exactly 100x or 1/100x
 *   the expected value is held as `unit_mismatch_suspected`, never
 *   enrolled on a guess.
 * - `collection.succeeded` carries `data.product_cart[]` (product ids),
 *   `data.charge_id`, `data.checkout_id`, and `data.amount`/`currency`
 *   in the PAYMENT currency — under adaptive pricing that is the buyer's
 *   local currency, not USD. `data.settlement_amount`/`_currency` is
 *   what was credited. `checkout.completed` carries NO product field;
 *   product identity and the BASE (price) amount/currency come from
 *   `GET /v1/checkout-sessions/{id}` (`products[]`, `amount`, `currency`,
 *   `billing_currency`, `customer_details`). No payment-link id is
 *   documented in any event. `checkout.expired` mirrors
 *   `checkout.completed` with status "expired", charge null, and no
 *   `customer_details`; expiry is not final (a late payment can still
 *   complete the checkout).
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

/** Minor units (cents/kobo) → Bachs major units. See unit note above. */
export function bachsMinorToMajor(amountMinor: number): number {
  return Math.round(amountMinor) / 100;
}

/** Bachs major units → minor units (cents/kobo). See unit note above. */
export function bachsMajorToMinor(amountMajor: number): number {
  return Math.round(amountMajor * 100);
}

/**
 * Parse a Bachs amount (documented as a decimal string in major units,
 * e.g. "19.99") into minor units. Accepts numbers defensively. Returns
 * null for anything unparseable — never guesses.
 */
export function parseBachsAmountMinor(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? bachsMajorToMinor(value) : null;
  }
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/,/g, "");
    if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? bachsMajorToMinor(n) : null;
  }
  return null;
}

/** Minor units → the decimal-string form Bachs documents ("19.99"). */
export function bachsMinorToAmountString(amountMinor: number): string {
  return (Math.round(amountMinor) / 100).toFixed(2);
}

/**
 * Payment corridors (`payment_method_types`) offered on a native USD
 * checkout session. Corridor identifiers are documented at
 * docs.bachs.io/api-reference/payments/create-checkout-session and
 * /guides/payments/payment-method-support: USD_CARD plus one Mobile
 * Money corridor per supported market. NOTE: corridors do NOT belong in
 * `pricing.currency_options` — that field is a map of ISO currency code
 * → fixed amount string for local pricing, a different feature.
 * Restricting `payment_method_types` never adds a corridor the account
 * is not enabled for; adaptive pricing (account toggle) is what lets a
 * USD-priced checkout be paid in the buyer's local currency.
 */
export const BACHS_USD_PAYMENT_METHOD_TYPES = [
  "USD_CARD",
  "MOMO_GHS",
  "MOMO_KES",
  "MOMO_TZS",
  "MOMO_UGX",
  "MOMO_XAF",
  "MOMO_XOF",
  "MOMO_RWF",
  "MOMO_MWK",
  "MOMO_ZMW",
] as const;

/**
 * Corridors for native USD sessions, overridable via
 * BACHS_PAYMENT_METHOD_TYPES (comma-separated) without a deploy. An
 * empty/invalid override falls back to the documented default list.
 */
export function bachsUsdPaymentMethodTypes(
  env: Record<string, string | undefined> = {},
): string[] {
  const raw = env.BACHS_PAYMENT_METHOD_TYPES?.trim();
  if (raw) {
    const list = raw
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter((s) => /^[A-Z0-9_]+$/.test(s));
    if (list.length > 0) return list;
  }
  return [...BACHS_USD_PAYMENT_METHOD_TYPES];
}

/**
 * Parse the POST /v1/checkout-sessions response. The documented hosted
 * checkout URL field is `checkout_url` (docs.bachs.io create-checkout-
 * session, re-verified 2026-12-10 after the live failure where the
 * client read `url` and threw "did not return a checkout URL" on a
 * successfully created session). `url`/`id` are accepted defensively
 * for shape drift, but `checkout_url`/`checkout_id` win. Returns null
 * when either half is missing or not a non-empty string.
 */
export function parseBachsCheckoutCreateResponse(
  json: unknown,
): { id: string; url: string } | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  const id = [o.checkout_id, o.id].find(
    (v): v is string => typeof v === "string" && v.trim().length > 0,
  );
  const url = [o.checkout_url, o.url].find(
    (v): v is string => typeof v === "string" && /^https?:\/\//.test(v.trim()),
  );
  if (!id || !url) return null;
  return { id: id.trim(), url: url.trim() };
}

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
): { timestamp: number; signatures: string[] } | null {
  if (!header) return null;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") {
      const n = Number(value);
      if (Number.isFinite(n)) timestamp = n;
    } else if (key === "v1" && value) {
      // During secret rotation v1= repeats once per valid secret.
      signatures.push(value);
    }
  }
  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

/**
 * Verify a Bachs webhook signature. Prefers the V2 header (with the 300s
 * replay window); falls back to the plain signature header when V2 is
 * absent. Per docs.bachs.io both carry HMAC-SHA256 of
 * "{timestamp}.{raw_body}"; the plain header's timestamp arrives in
 * `X-Bachs-Timestamp`. A raw-body-only digest is also accepted as a
 * last-resort fallback for older senders. Returns false for
 * missing/malformed headers, stale timestamps, and any signature
 * mismatch. Verification runs against the exact raw body bytes.
 */
export function verifyBachsWebhookSignature(params: {
  rawBody: string;
  signatureV2Header: string | null | undefined;
  legacySignatureHeader: string | null | undefined;
  timestampHeader?: string | null | undefined;
  secret: string | null | undefined;
  /** Unix seconds; injectable for tests. Defaults to now. */
  nowSeconds?: number;
}): boolean {
  const { rawBody, secret } = params;
  if (!secret) return false;
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);

  const v2 = parseBachsSignatureV2(params.signatureV2Header);
  if (v2) {
    if (Math.abs(now - v2.timestamp) > BACHS_SIGNATURE_TOLERANCE_SECONDS) return false;
    const expected = createHmac("sha256", secret)
      .update(`${v2.timestamp}.${rawBody}`, "utf8")
      .digest("hex");
    return v2.signatures.some((sig) => timingSafeHexEqual(expected, sig));
  }

  const legacy = params.legacySignatureHeader?.trim().replace(/^sha256=/i, "");
  if (legacy) {
    const ts = Number(params.timestampHeader);
    if (Number.isFinite(ts) && ts > 0) {
      if (Math.abs(now - ts) > BACHS_SIGNATURE_TOLERANCE_SECONDS) return false;
      const expected = createHmac("sha256", secret)
        .update(`${ts}.${rawBody}`, "utf8")
        .digest("hex");
      if (timingSafeHexEqual(expected, legacy)) return true;
    }
    const rawExpected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    return timingSafeHexEqual(rawExpected, legacy);
  }

  return false;
}

export type BachsEventKind = "success" | "expired" | "other";

export type BachsEvent = {
  id: string | null;
  type: string;
  kind: BachsEventKind;
  /** Our merchant reference, when the payload carries one (native checkout). */
  reference: string | null;
  /** Bachs checkout session id (chk_...), when identifiable. */
  checkoutId: string | null;
  /** Bachs charge/payment id (ch_... / pay_...), when identifiable. */
  paymentId: string | null;
  /** Product ids from data.product_cart[] (collection.succeeded) or fallbacks. */
  productIds: string[];
  /** Payment-link id (pl_...) if one ever appears; not documented in events. */
  paymentLinkId: string | null;
  customerEmail: string | null;
  customerName: string | null;
  customerPhone: string | null;
  /** data.amount in minor units (payment currency on collection events). */
  amountMinor: number | null;
  currency: string | null;
  settlementAmountMinor: number | null;
  settlementCurrency: string | null;
  /** data.status verbatim (e.g. "SUCCEEDED", "completed", "expired"). */
  status: string | null;
  /** data.payment_status verbatim ("paid" | "no_payment_required" | null). */
  paymentStatus: string | null;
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

function arr(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (v): v is Record<string, unknown> =>
          Boolean(v) && typeof v === "object" && !Array.isArray(v),
      )
    : [];
}

/**
 * Defensive identity extraction shared by webhook events and API objects
 * (checkout session / payment). Documented paths first
 * (docs.bachs.io, 2026-12-10), then plausible fallbacks, because no real
 * payload has been observed yet. Never invents values: absent stays null.
 */
export function extractBachsIdentity(data: Record<string, unknown>): {
  reference: string | null;
  checkoutId: string | null;
  paymentId: string | null;
  productIds: string[];
  paymentLinkId: string | null;
  customerEmail: string | null;
  customerName: string | null;
  customerPhone: string | null;
  amountMinor: number | null;
  currency: string | null;
  settlementAmountMinor: number | null;
  settlementCurrency: string | null;
} {
  const checkout = obj(data.checkout);
  const charge = obj(data.charge);
  const payment = obj(data.payment);
  const customer = obj(data.customer);
  const customerDetails = obj(data.customer_details);
  const metadata = obj(data.metadata);
  const pricing = obj(data.pricing);
  const dataId = str(data.id) || str(data.checkout_id);

  const reference = str(data.reference) || str(checkout.reference) || null;
  const checkoutId =
    str(data.checkout_id) ||
    str(checkout.id) ||
    str(checkout.checkout_id) ||
    (dataId.startsWith("chk_") ? dataId : null);
  const paymentId =
    str(data.charge_id) ||
    str(data.payment_id) ||
    str(charge.id) ||
    str(charge.payment_id) ||
    str(payment.id) ||
    str(payment.payment_id) ||
    (dataId && !dataId.startsWith("chk_") && /^(ch_|pay_)/.test(dataId) ? dataId : null);

  const productIds = new Set<string>();
  for (const item of [
    ...arr(data.product_cart),
    ...arr(data.products),
    ...arr(data.line_items),
    ...arr(checkout.product_cart),
    ...arr(checkout.products),
  ]) {
    const pid = str(item.product_id) || str(obj(item.product).id) || str(item.id);
    if (pid.startsWith("prod_")) productIds.add(pid);
  }
  for (const candidate of [
    str(data.product_id),
    str(obj(data.product).id),
    str(metadata.product_id),
    str(checkout.product_id),
  ]) {
    if (candidate.startsWith("prod_")) productIds.add(candidate);
  }

  let paymentLinkId: string | null = null;
  for (const candidate of [
    str(data.payment_link_id),
    str(obj(data.payment_link).id),
    str(data.link_id),
    str(metadata.payment_link_id),
    str(data.payment_link_url),
    str(data.payment_link),
    str(metadata.payment_link_url),
  ]) {
    const m = candidate.match(/\bpl_[A-Za-z0-9]+\b/);
    if (m) {
      paymentLinkId = m[0];
      break;
    }
  }

  const customerEmail =
    (str(customerDetails.email) ||
      str(customer.email) ||
      str(data.customer_email) ||
      str(data.email) ||
      "").toLowerCase() || null;
  const customerName =
    str(customerDetails.name) ||
    str(customer.name) ||
    str(data.customer_name) ||
    null;
  const customerPhone =
    str(customer.phone_number) ||
    str(customer.phone) ||
    str(data.customer_phone) ||
    str(data.phone_number) ||
    null;

  const amountMinor =
    parseBachsAmountMinor(data.amount) ??
    parseBachsAmountMinor(pricing.amount) ??
    parseBachsAmountMinor(charge.amount) ??
    parseBachsAmountMinor(data.total);
  const currency =
    (str(data.currency) || str(pricing.currency) || str(charge.currency) || "")
      .toUpperCase() || null;
  const settlementAmountMinor =
    parseBachsAmountMinor(data.settlement_amount) ??
    parseBachsAmountMinor(charge.settlement_amount);
  const settlementCurrency =
    (str(data.settlement_currency) || str(charge.settlement_currency) || "")
      .toUpperCase() || null;

  return {
    reference,
    checkoutId,
    paymentId,
    productIds: [...productIds],
    paymentLinkId,
    customerEmail,
    customerName,
    customerPhone,
    amountMinor,
    currency,
    settlementAmountMinor,
    settlementCurrency,
  };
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
  const identity = extractBachsIdentity(data);

  return {
    id: str(root.id) || null,
    type,
    kind: SUCCESS_EVENT_TYPES.has(type)
      ? "success"
      : type === "checkout.expired"
        ? "expired"
        : "other",
    ...identity,
    status: str(data.status) || null,
    paymentStatus: str(data.payment_status) || null,
    data,
  };
}

export type BachsAmountVerdict =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "unit_mismatch_suspected"
        | "amount_mismatch"
        | "currency_mismatch"
        | "amount_missing";
    };

/**
 * Diagnostic guard for external (payment-link) fulfilment: the verified
 * BASE amount/currency must equal the catalog price exactly. A verified
 * amount exactly 100x or 1/100x expected is reported as
 * `unit_mismatch_suspected` so the first real payload immediately tells
 * us if the major-unit assumption is wrong; a non-USD base currency
 * (adaptive-pricing local-currency reporting) is `currency_mismatch`.
 * Either way the payment is HELD, never enrolled on a guess.
 */
export function classifyBachsExternalAmount(params: {
  expectedAmountMinor: number;
  verifiedAmountMinor: number | null;
  verifiedCurrency: string | null | undefined;
}): BachsAmountVerdict {
  const currency = String(params.verifiedCurrency ?? "").toUpperCase();
  if (currency && currency !== "USD") return { ok: false, reason: "currency_mismatch" };
  if (params.verifiedAmountMinor === null) return { ok: false, reason: "amount_missing" };
  if (params.verifiedAmountMinor === params.expectedAmountMinor && currency === "USD") {
    return { ok: true };
  }
  if (
    params.verifiedAmountMinor === params.expectedAmountMinor * 100 ||
    params.expectedAmountMinor === params.verifiedAmountMinor * 100
  ) {
    return { ok: false, reason: "unit_mismatch_suspected" };
  }
  if (!currency) return { ok: false, reason: "currency_mismatch" };
  return { ok: false, reason: "amount_mismatch" };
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
