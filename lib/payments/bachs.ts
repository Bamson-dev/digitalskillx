import "server-only";
import { bachsApiBaseUrl, getBachsSecretKey } from "@/lib/env-bachs";
import { runtimeEnv } from "@/lib/runtime-env";
import {
  bachsMinorToAmountString,
  bachsUsdPaymentMethodTypes,
  extractBachsIdentity,
  mapBachsStatus,
  parseBachsAmountMinor,
  parseBachsCheckoutCreateResponse,
} from "@/lib/payments/bachs-core";
import { secureLog } from "@/lib/secure-log";
import { assertNotStagingForCharge } from "@/lib/staging-guard-server";
import type { VerifiedPayment } from "@/lib/payments/types";
import type { VerifiedTransaction } from "@/lib/paystack";

/**
 * Bachs API client (docs.bachs.io, verified 2026-12-07; shapes
 * re-verified 2026-12-10 for the international payment-link funnel).
 *
 * - Base URL: BACHS_API_BASE_URL (default https://api.bachs.io; sandbox
 *   https://sandbox-api.bachs.io). Auth: Bearer secret key.
 * - Create checkout: POST /v1/checkout-sessions. Raw-amount sessions use
 *   `pricing: { currency, amount }` with amount a decimal STRING in
 *   major units; corridors are restricted via `payment_method_types`
 *   (USD_CARD, MOMO_GHS, ...). `pricing.currency_options` is a different
 *   feature (fixed local prices as a currency→amount map) and is not
 *   sent. Adaptive pricing is an account toggle, not a session field.
 *   `customer_bears_fee: false` makes the merchant absorb the
 *   processing fee so the buyer total equals the course price.
 * - Verify: GET /v1/checkout-sessions/{id} is the documented source of
 *   truth — top-level amount/currency are the BASE (price) values,
 *   `billing_currency` is what the buyer selected, `products[]` carries
 *   product identity, `customer_details` the buyer-supplied identity,
 *   and `charge` the collected payment. GET /v1/payments/{id} exists
 *   but its full field list is not documented; it is only a fallback.
 *
 * Amounts cross the API boundary as decimal strings in MAJOR units;
 * everything inside DigitalSkillX is minor units (cents for USD).
 *
 * Bachs is the USD gateway ONLY (Paystack owns NGN). Every checkout
 * session created here is USD, priced from the course's stored `price_usd`
 * exactly as recorded on the transaction — never converted from naira.
 */

const BACHS_TIMEOUT_MS = 15_000;

export type BachsCheckoutSession = {
  checkout_id?: string;
  id?: string;
  checkout_url?: string;
  url?: string;
  status?: string;
  payment_status?: string | null;
  reference?: string | null;
  amount?: string | number;
  currency?: string | null;
  billing_currency?: string | null;
  payment_method?: string | null;
  products?: Array<Record<string, unknown>> | null;
  customer?: { id?: string; customer_id?: string; email?: string; name?: string; phone_number?: string | null } | null;
  customer_details?: { email?: string; name?: string } | null;
  charge?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  [key: string]: unknown;
};

export type BachsPayment = {
  id?: string;
  payment_id?: string;
  status?: string;
  amount?: string | number;
  currency?: string;
  reference?: string;
  checkout_id?: string;
  customer?: { name?: string; email?: string } | null;
  [key: string]: unknown;
};

async function bachsFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const secret = await getBachsSecretKey();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BACHS_TIMEOUT_MS);
  try {
    const res = await fetch(`${bachsApiBaseUrl()}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
      signal: controller.signal,
      cache: "no-store",
    });
    const json = (await res.json().catch(() => null)) as
      | (T & { error?: string; message?: string; code?: string })
      | null;
    if (!res.ok || !json) {
      // Server-side visibility: status + Bachs error code/message only,
      // never the secret or request body. The thrown message stays
      // plain for the buyer.
      secureLog("error", "bachs/api", "request_failed", {
        path,
        status: res.status,
        code: typeof json?.code === "string" ? json.code : null,
        detail: String(json?.message || json?.error || "").slice(0, 300) || null,
      });
      throw new Error(
        (json && (json.message || json.error)) || `Bachs request failed (${res.status})`,
      );
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

export async function createBachsCheckoutSession(params: {
  reference: string;
  customerName: string;
  customerEmail: string;
  amountMinor: number;
  currency: "USD";
  courseTitle: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<{ id: string; url: string }> {
  // Staging cannot charge through any provider.
  assertNotStagingForCharge();
  const session = await bachsFetch<BachsCheckoutSession>("/v1/checkout-sessions", {
    method: "POST",
    body: JSON.stringify({
      reference: params.reference,
      customer: { name: params.customerName, email: params.customerEmail },
      pricing: {
        currency: params.currency,
        amount: bachsMinorToAmountString(params.amountMinor),
      },
      // USD card + Mobile Money corridors (docs.bachs.io). Overridable
      // via BACHS_PAYMENT_METHOD_TYPES. Restriction only — never adds a
      // corridor the account is not enabled for.
      payment_method_types: bachsUsdPaymentMethodTypes({
        BACHS_PAYMENT_METHOD_TYPES:
          runtimeEnv("BACHS_PAYMENT_METHOD_TYPES") ?? process.env.BACHS_PAYMENT_METHOD_TYPES,
      }),
      // Merchant absorbs the processing fee (owner decision
      // 2026-12-11): buyer total is exactly the course price, matching
      // the payment links. Docs: customer_bears_fee=false on
      // POST /v1/checkout-sessions overrides the account fee_handling
      // default (docs.bachs.io/connect/processing-fees).
      customer_bears_fee: false,
      metadata: { course_title: params.courseTitle },
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
    }),
  });
  // Documented response field is `checkout_url` (not `url`).
  const parsed = parseBachsCheckoutCreateResponse(session);
  if (!parsed) {
    secureLog("error", "bachs/api", "checkout_create_missing_url", {
      reference: params.reference,
      responseKeys: Object.keys(session as Record<string, unknown>).slice(0, 20),
    });
    throw new Error("Bachs did not return a checkout URL.");
  }
  return parsed;
}

export async function getBachsCheckoutSession(
  sessionId: string,
): Promise<BachsCheckoutSession | null> {
  try {
    return await bachsFetch<BachsCheckoutSession>(
      `/v1/checkout-sessions/${encodeURIComponent(sessionId)}`,
    );
  } catch {
    return null;
  }
}

export async function getBachsPayment(paymentId: string): Promise<BachsPayment | null> {
  try {
    return await bachsFetch<BachsPayment>(`/v1/payments/${encodeURIComponent(paymentId)}`);
  } catch {
    return null;
  }
}

/**
 * Server-side verification for one of our transactions. Never trusts the
 * browser redirect: re-reads the checkout session (and the payment, when
 * its id is known) from Bachs and checks the session carries OUR
 * reference. Returns a VerifiedPayment in minor units, or null when
 * Bachs cannot be reached / the session does not exist.
 *
 * Money truth is the session's BASE amount/currency (documented), so an
 * adaptive-pricing payment collected in GHS/KES still verifies as the
 * USD price we charged. The payment object is only a fallback.
 */
export async function verifyBachsPayment(params: {
  reference: string;
  checkoutId: string | null;
  paymentId?: string | null;
}): Promise<VerifiedPayment | null> {
  let session: BachsCheckoutSession | null = null;
  if (params.checkoutId) {
    session = await getBachsCheckoutSession(params.checkoutId);
    if (session && session.reference && session.reference !== params.reference) {
      return null;
    }
  }

  let payment: BachsPayment | null = null;
  if (!session && params.paymentId) {
    payment = await getBachsPayment(params.paymentId);
    if (payment && payment.reference && payment.reference !== params.reference) {
      return null;
    }
    const sessionId = payment?.checkout_id ?? null;
    if (sessionId) {
      session = await getBachsCheckoutSession(sessionId);
      if (session && session.reference && session.reference !== params.reference) {
        return null;
      }
    }
  }

  if (!payment && !session) return null;

  const sessionIdentity = session
    ? extractBachsIdentity(session as Record<string, unknown>)
    : null;
  const status = mapBachsStatus(
    session?.payment_status === "succeeded"
      ? "succeeded"
      : (session?.status ?? payment?.status),
  );
  const amountMinor =
    sessionIdentity?.amountMinor ?? parseBachsAmountMinor(payment?.amount);
  if (amountMinor === null) return null;

  return {
    provider: "bachs",
    reference: params.reference,
    status,
    amountMinor,
    // No currency fallback: a verification that cannot state its currency
    // must never match a transaction (fulfilment requires currency "USD"
    // and the exact recorded amount — see completePaidCheckout).
    currency: String(sessionIdentity?.currency ?? payment?.currency ?? "").toUpperCase(),
    customerEmail:
      sessionIdentity?.customerEmail ??
      payment?.customer?.email?.trim().toLowerCase() ??
      null,
    customerName:
      sessionIdentity?.customerName ?? payment?.customer?.name?.trim() ?? null,
    providerObjectId:
      sessionIdentity?.paymentId ?? payment?.payment_id ?? payment?.id ?? session?.checkout_id ?? session?.id ?? null,
  };
}

/**
 * Adapter into the shape lib/guest-checkout.ts already consumes for
 * Paystack, so the shared fulfilment core stays provider-agnostic.
 * `metadata.course_id` is filled from OUR transaction row by the caller —
 * Bachs sessions carry our reference, not our course id.
 */
export function bachsVerifiedToTransactionShape(
  verified: VerifiedPayment,
  courseId: string | null,
  buyerEmail: string | null,
  buyerName: string | null,
): VerifiedTransaction {
  return {
    status: verified.status === "success" ? "success" : verified.status,
    reference: verified.reference,
    amount: verified.amountMinor,
    currency: verified.currency,
    metadata: {
      ...(courseId ? { course_id: courseId } : {}),
      ...(buyerEmail ? { buyer_email: buyerEmail } : {}),
      ...(buyerName ? { buyer_full_name: buyerName } : {}),
    },
    customer: {
      email: verified.customerEmail ?? undefined,
      first_name: verified.customerName ?? undefined,
    },
  };
}

export type BachsListItem = Record<string, unknown> & {
  id?: string; reference?: string | null; checkout_id?: string | null;
  status?: string | null; payment_status?: string | null;
  amount?: string | number | null; currency?: string | null;
  created_at?: string | null; createdAt?: string | null;
};
function listItems(json: unknown): BachsListItem[] {
  if (Array.isArray(json)) return json as BachsListItem[];
  const o = (json ?? {}) as Record<string, unknown>;
  for (const k of ["items", "data", "payments", "refunds", "results"]) {
    if (Array.isArray(o[k])) return o[k] as BachsListItem[];
  }
  return [];
}
/** Page through a Bachs list endpoint (limit/offset, newest first assumed). */
export async function listBachs(path: "/v1/payments" | "/v1/refunds", max = 500): Promise<BachsListItem[]> {
  const out: BachsListItem[] = [];
  for (let offset = 0; offset < max; offset += 100) {
    const json = await bachsFetch<unknown>(`${path}?limit=100&offset=${offset}`);
    const items = listItems(json);
    out.push(...items);
    if (items.length < 100) break;
  }
  return out.slice(0, max);
}
