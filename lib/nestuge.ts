import { createHmac, timingSafeEqual } from "crypto";

/**
 * Nestuge webhook primitives — pure helpers, safe to import from tests.
 *
 * Nestuge delivers events as JSON with three headers; the one that matters is
 * `X-Nestuge-Signature: sha256=<hex>` — an HMAC-SHA256 of the RAW request body
 * keyed by the endpoint's signing secret (shown once, whsec_..., at creation).
 * Verification must run against the exact raw bytes: re-serialised JSON will
 * not match. The sale event is `transaction.succeeded` whose `data` is the
 * Transaction: { txref, status: "successful", amount, currency,
 * customer: { name, email }, resourceID (the product id), metadata }.
 */

export const NESTUGE_PRICE_USD = 19.99;
export const NESTUGE_PRICE_USD_MINOR = 1999;
export const NESTUGE_COURSE_PRODUCT_KEY = "ai-ads-automation-masterclass";
export const NESTUGE_META_PIXEL_ID = "1043090941844015";

export function verifyNestugeSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  if (!secret || !signatureHeader) return false;
  const received = signatureHeader.trim().replace(/^sha256=/i, "");
  if (!/^[0-9a-f]{64}$/i.test(received)) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(received.toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export type NestugeTransaction = {
  txref: string;
  status: string;
  amount: number;
  currency: string;
  customerName: string | null;
  customerEmail: string;
  resourceID: string | null;
};

export type NestugeEvent = {
  id: string | null;
  type: string;
  transaction: NestugeTransaction | null;
};

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : NaN;
}

/** Parse the event envelope. Returns null when the body is not a Nestuge event. */
export function parseNestugeEvent(rawBody: string): NestugeEvent | null {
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
  const data =
    root.data && typeof root.data === "object" && !Array.isArray(root.data)
      ? (root.data as Record<string, unknown>)
      : null;
  let transaction: NestugeTransaction | null = null;
  if (data) {
    const customer =
      data.customer && typeof data.customer === "object" && !Array.isArray(data.customer)
        ? (data.customer as Record<string, unknown>)
        : {};
    transaction = {
      txref: str(data.txref),
      status: str(data.status),
      amount: num(data.amount),
      currency: str(data.currency).toUpperCase(),
      customerName: str(customer.name) || null,
      customerEmail: str(customer.email).toLowerCase(),
      resourceID: str(data.resourceID) || null,
    };
  }
  return { id: str(root.id) || null, type, transaction };
}

/**
 * Price gate. USD sales must match the $19.99 price (major 19.99 or minor
 * 1999 — the docs example is ambiguous about units, so both are accepted).
 * Other currencies are the buyer's local-currency charge for the same
 * fixed-price product (GHS, KES, XAF…): the signature and the product pin
 * are the authenticity gates there, so non-USD amounts are accepted and
 * logged by the caller rather than rejecting a genuine sale.
 */
export function nestugeAmountAcceptable(amount: number, currency: string): boolean {
  if (!Number.isFinite(amount) || amount <= 0) return false;
  if (currency === "USD") {
    return amount === NESTUGE_PRICE_USD || amount === NESTUGE_PRICE_USD_MINOR;
  }
  return true;
}

/** Transactions-table reference for a Nestuge sale (the txref stays recoverable). */
export function nestugeDbReference(txref: string): string {
  return `nestuge_${txref}`;
}
