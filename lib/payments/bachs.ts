import "server-only";
import { bachsApiBaseUrl, getBachsSecretKey } from "@/lib/env-bachs";
import {
  BACHS_USD_CURRENCY_OPTIONS,
  bachsMajorToMinor,
  bachsMinorToMajor,
  mapBachsStatus,
} from "@/lib/payments/bachs-core";
import type { VerifiedPayment } from "@/lib/payments/types";
import type { VerifiedTransaction } from "@/lib/paystack";

/**
 * Bachs API client (docs.bachs.io, verified 2026-12-07).
 *
 * - Base URL: BACHS_API_BASE_URL (default https://api.bachs.io; sandbox
 *   https://sandbox-api.bachs.io). Auth: Bearer secret key.
 * - Create checkout: POST /v1/checkout-sessions → { id: "chk_...", url }.
 * - Verify: GET /v1/checkout-sessions/{id}, GET /v1/payments/{payment_id}.
 *
 * Amounts cross the API boundary in MAJOR units (see the MUST-VERIFY note
 * in lib/payments/bachs-core.ts); everything inside DigitalSkillX is minor
 * units (cents for USD).
 *
 * Bachs is the USD gateway ONLY (Paystack owns NGN). Every checkout
 * session created here is USD, priced from the course's stored `price_usd`
 * exactly as recorded on the transaction — never converted from naira.
 */

const BACHS_TIMEOUT_MS = 15_000;

type BachsCheckoutSession = {
  id: string;
  url?: string;
  status?: string;
  reference?: string;
  payment_methods?: string[];
  pricing?: { currency?: string; amount?: number };
  customer?: { name?: string; email?: string };
  [key: string]: unknown;
};

type BachsPayment = {
  id: string;
  status?: string;
  amount?: number;
  currency?: string;
  payment_method?: string;
  reference?: string;
  checkout_id?: string;
  customer?: { name?: string; email?: string };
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
      | (T & { error?: string; message?: string })
      | null;
    if (!res.ok || !json) {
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
  const amountMajor = bachsMinorToMajor(params.amountMinor);
  const session = await bachsFetch<BachsCheckoutSession>("/v1/checkout-sessions", {
    method: "POST",
    body: JSON.stringify({
      reference: params.reference,
      customer: { name: params.customerName, email: params.customerEmail },
      pricing: {
        currency: params.currency,
        amount: amountMajor,
        // USD checkouts are offered over the dollar-card corridor
        // (docs.bachs.io checkout-session currency_options).
        currency_options: [...BACHS_USD_CURRENCY_OPTIONS],
      },
      line_items: [
        {
          name: params.courseTitle,
          description: params.courseTitle,
          amount: amountMajor,
          currency: params.currency,
          quantity: 1,
        },
      ],
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
    }),
  });
  if (!session.id || !session.url) {
    throw new Error("Bachs did not return a checkout URL.");
  }
  return { id: session.id, url: session.url };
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
 * browser redirect: re-reads the checkout session (and the payment, when its
 * id is known) from Bachs and checks the session carries OUR reference.
 * Returns a VerifiedPayment in minor units, or null when Bachs cannot be
 * reached / the session does not exist.
 */
export async function verifyBachsPayment(params: {
  reference: string;
  checkoutId: string | null;
  paymentId?: string | null;
}): Promise<VerifiedPayment | null> {
  let payment: BachsPayment | null = null;
  if (params.paymentId) {
    payment = await getBachsPayment(params.paymentId);
    if (payment && payment.reference && payment.reference !== params.reference) {
      return null;
    }
  }

  let session: BachsCheckoutSession | null = null;
  const sessionId = params.checkoutId ?? payment?.checkout_id ?? null;
  if (sessionId) {
    session = await getBachsCheckoutSession(sessionId);
    if (session && session.reference && session.reference !== params.reference) {
      return null;
    }
  }

  if (!payment && !session) return null;

  // Prefer the payment record for money truth; fall back to the session.
  const status = mapBachsStatus(payment?.status ?? session?.status);
  const amountMajor =
    typeof payment?.amount === "number"
      ? payment.amount
      : typeof session?.pricing?.amount === "number"
        ? session.pricing.amount
        : NaN;
  if (!Number.isFinite(amountMajor)) return null;

  return {
    provider: "bachs",
    reference: params.reference,
    status,
    amountMinor: bachsMajorToMinor(amountMajor),
    // No currency fallback: a verification that cannot state its currency
    // must never match a transaction (fulfilment requires currency "USD"
    // and the exact recorded amount — see completePaidCheckout).
    currency: String(payment?.currency ?? session?.pricing?.currency ?? "").toUpperCase(),
    customerEmail:
      payment?.customer?.email?.trim().toLowerCase() ||
      session?.customer?.email?.trim().toLowerCase() ||
      null,
    customerName: payment?.customer?.name?.trim() || session?.customer?.name?.trim() || null,
    providerObjectId: payment?.id ?? session?.id ?? null,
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
