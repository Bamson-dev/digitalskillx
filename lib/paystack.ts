import "server-only";
import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getPaystackSecretKey, paystackSecretKeyConfigured } from "@/lib/env-paystack";
import { runtimeEnv } from "@/lib/runtime-env";
import { isStagingServer, STAGING_PAYMENTS_OFF_MESSAGE } from "@/lib/staging-guard-server";
import type { Database } from "@/types/database";

const BASE = "https://api.paystack.co";

export async function paystackConfigured(supabase?: SupabaseClient<Database>) {
  return paystackSecretKeyConfigured(supabase);
}

export function publicKey() {
  return runtimeEnv("NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY") ?? "";
}

/**
 * Charging guard: on staging, or when the Paystack keys are empty,
 * checkout cannot charge and shows exactly the staging message.
 * Verification paths are not guarded; they never move money.
 */
async function chargeSecretKey(supabase?: SupabaseClient<Database>): Promise<string> {
  if (isStagingServer()) throw new Error(STAGING_PAYMENTS_OFF_MESSAGE);
  try {
    return await getPaystackSecretKey(supabase);
  } catch {
    throw new Error(STAGING_PAYMENTS_OFF_MESSAGE);
  }
}

export type InitializeParams = {
  email: string;
  amountMinor: number;
  currency: "NGN" | "USD";
  reference: string;
  callbackUrl: string;
  metadata: Record<string, string>;
  /** Pre-fills customer name on Paystack checkout. */
  customerName?: string;
  /** Payment channels to offer, e.g. card, bank, ussd, bank_transfer. */
  channels?: string[];
};

export async function initializeTransaction(
  params: InitializeParams,
  supabase?: SupabaseClient<Database>,
) {
  const secret = await chargeSecretKey(supabase);
  const res = await fetch(`${BASE}/transaction/initialize`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: params.email,
      amount: params.amountMinor,
      reference: params.reference,
      callback_url: params.callbackUrl,
      metadata: params.metadata,
      currency: params.currency,
      ...(params.customerName ? { name: params.customerName } : {}),
      ...(params.channels?.length ? { channels: params.channels } : {}),
    }),
  });
  const json = await res.json();
  if (!json.status) {
    throw new Error(json.message ?? "Paystack initialization failed");
  }
  return json.data as {
    authorization_url: string;
    access_code: string;
    reference: string;
  };
}

/** Verify Paystack webhook HMAC signature (constant-time compare). */
export async function verifyWebhookSignature(
  rawBody: string,
  signature: string | null,
  supabase?: SupabaseClient<Database>,
) {
  if (!signature) return false;
  const secret = await getPaystackSecretKey(supabase);
  const hash = crypto.createHmac("sha512", secret).update(rawBody).digest("hex");
  try {
    const a = Buffer.from(hash, "utf8");
    const b = Buffer.from(signature, "utf8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export type VerifiedTransaction = {
  status: string;
  reference: string;
  amount: number;
  currency: string;
  metadata: Record<string, string>;
  customer?: {
    email?: string;
    first_name?: string;
    last_name?: string;
    phone?: string;
  };
  page?: { slug?: string; name?: string } | null;
  plan?: { name?: string; plan_code?: string } | null;
  authorization?: {
    authorization_code?: string;
    last4?: string;
    reusable?: boolean;
    channel?: string;
    bank?: string;
    card_type?: string;
  } | null;
};

const PAYSTACK_VERIFY_TIMEOUT_MS = 12_000;

export async function verifyTransaction(
  reference: string,
  supabase?: SupabaseClient<Database>,
): Promise<VerifiedTransaction | null> {
  const secret = await getPaystackSecretKey(supabase);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PAYSTACK_VERIFY_TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${secret}` },
      signal: controller.signal,
      cache: "no-store",
    });
    const json = await res.json();
    if (!json.status) return null;
    return json.data as VerifiedTransaction;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function generateReference() {
  return `dsx_${crypto.randomUUID().replace(/-/g, "")}`;
}

/**
 * Charge a saved card authorization (one-click upsell). Only ever called
 * after an explicit buyer tap and only when the funnel one-click setting
 * is ON. The authorization code stays server-side.
 */
export async function chargeAuthorization(
  params: {
    authorizationCode: string;
    email: string;
    amountMinor: number;
    reference: string;
    metadata: Record<string, string>;
  },
  supabase?: SupabaseClient<Database>,
) {
  const secret = await chargeSecretKey(supabase);
  const res = await fetch(`${BASE}/transaction/charge_authorization`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      authorization_code: params.authorizationCode,
      email: params.email,
      amount: params.amountMinor,
      reference: params.reference,
      metadata: params.metadata,
      currency: "NGN",
    }),
  });
  const json = await res.json();
  if (!json.status) {
    throw new Error(json.message ?? "Card charge failed");
  }
  return json.data as { status: string; reference: string; amount: number };
}

/** True when the configured secret key is a Paystack test key. Never exposes the key. */
export async function paystackTestMode(
  supabase?: SupabaseClient<Database>,
): Promise<boolean> {
  try {
    const secret = await getPaystackSecretKey(supabase);
    return secret.trim().startsWith("sk_test_");
  } catch {
    return false;
  }
}

/** Set PAYSTACK_USD_ENABLED=true when your Paystack account supports USD settlement. */
export function paystackUsdEnabled() {
  return runtimeEnv("PAYSTACK_USD_ENABLED") === "true";
}
