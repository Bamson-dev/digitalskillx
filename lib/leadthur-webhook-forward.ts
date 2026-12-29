import "server-only";
import { runtimeEnv } from "@/lib/runtime-env";
import { secureLog } from "@/lib/secure-log";

/**
 * One Paystack webhook endpoint for both brands, hosted on DigitalSkillX
 * (207). Paystack allows a single webhook URL per account, and the old
 * router host (backend.leadthur.com, on the retired 167 server) is down,
 * so the Paystack dashboard webhook points at
 * https://www.digitalskillx.com/api/webhooks/paystack and this module
 * forwards every signature-verified event to LeadThur on the same 207
 * host. The raw body and the original x-paystack-signature header are
 * forwarded byte-for-byte, so LeadThur verifies the Paystack HMAC itself
 * with the shared account secret — DigitalSkillX never re-signs and
 * LeadThur never has to trust a re-serialized payload.
 *
 * Configure with LEADTHUR_PAYSTACK_WEBHOOK_URL (Coolify env on the
 * DigitalSkillX app), pointing at LeadThur's internal address on 207,
 * e.g. http://<leadthur-container-or-host>:<port>/<paystack-webhook-path>.
 * Internal http is fine on the same host/network; the payload's integrity
 * comes from the Paystack signature, not the transport. Unset means
 * forwarding is off (DigitalSkillX-only behaviour, exactly as before);
 * the access-safety scheduler's 10-minute health check emails the owner
 * while it is unset or unreachable in production.
 */

export const LEADTHUR_FORWARD_FROM_HEADER = "x-dsx-forwarded-from";
export const LEADTHUR_FORWARD_FROM_VALUE = "digitalskillx";

const FORWARD_TIMEOUT_MS = 10_000;
const FORWARD_ATTEMPTS = 2;
const FORWARD_RETRY_DELAY_MS = 500;

export type LeadthurForwardResult = {
  /** LEADTHUR_PAYSTACK_WEBHOOK_URL is set to a usable, non-looping URL. */
  configured: boolean;
  /** LeadThur accepted the event (2xx), or forwarding is not configured. */
  ok: boolean;
  /** HTTP status from LeadThur on the last attempt, when it responded. */
  status: number | null;
  attempts: number;
  error: string | null;
};

/**
 * The configured LeadThur target, or null when unset/invalid. A target on
 * a DigitalSkillX host is rejected: forwarding to ourselves would loop
 * the event back into this same endpoint.
 */
export function leadthurPaystackWebhookUrl(
  raw: string | undefined = runtimeEnv("LEADTHUR_PAYSTACK_WEBHOOK_URL") ??
    process.env.LEADTHUR_PAYSTACK_WEBHOOK_URL,
): URL | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (host === "digitalskillx.com" || host.endsWith(".digitalskillx.com")) return null;
  return url;
}

export function isLeadthurWebhookForwardConfigured(): boolean {
  return leadthurPaystackWebhookUrl() !== null;
}

/** True when this request already came through the forwarder (loop guard). */
export function isForwardedPaystackWebhook(headers: {
  get(name: string): string | null;
}): boolean {
  return Boolean(headers.get(LEADTHUR_FORWARD_FROM_HEADER)?.trim());
}

type ForwardDeps = {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  url?: string;
};

/**
 * Forward one verified Paystack event to LeadThur. Never throws: the
 * caller decides the webhook response from the result (a failed forward
 * makes the endpoint answer 502 so Paystack redelivers to both brands;
 * DigitalSkillX fulfilment is idempotent, so redelivery is safe).
 * Retries once on a network error or 5xx; a 4xx is LeadThur rejecting
 * the event itself and is not retried here — Paystack redelivery is the
 * outer retry.
 */
export async function forwardPaystackWebhookToLeadthur(
  params: {
    rawBody: string;
    signature: string | null;
    event?: string | null;
    reference?: string | null;
  },
  deps: ForwardDeps = {},
): Promise<LeadthurForwardResult> {
  const url = leadthurPaystackWebhookUrl(deps.url);
  if (!url) {
    return { configured: false, ok: true, status: null, attempts: 0, error: null };
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep =
    deps.sleepImpl ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let lastStatus: number | null = null;
  let lastError: string | null = null;
  let attemptsMade = 0;
  for (let attempt = 1; attempt <= FORWARD_ATTEMPTS; attempt += 1) {
    attemptsMade = attempt;
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(params.signature ? { "x-paystack-signature": params.signature } : {}),
          [LEADTHUR_FORWARD_FROM_HEADER]: LEADTHUR_FORWARD_FROM_VALUE,
          "x-dsx-forwarded-at": new Date().toISOString(),
        },
        body: params.rawBody,
        cache: "no-store",
        signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
      });
      lastStatus = response.status;
      if (response.ok) {
        if (attempt > 1) {
          secureLog("info", "webhooks/paystack", "leadthur_forward_recovered", {
            event: params.event ?? null,
            reference: params.reference ?? null,
            status: response.status,
            attempt,
          });
        }
        return { configured: true, ok: true, status: response.status, attempts: attempt, error: null };
      }
      lastError = `LeadThur webhook answered HTTP ${response.status}`;
      if (response.status < 500) break;
    } catch (err) {
      lastStatus = null;
      lastError = err instanceof Error ? err.message : String(err);
    }
    if (attempt < FORWARD_ATTEMPTS) await sleep(FORWARD_RETRY_DELAY_MS);
  }

  secureLog("error", "webhooks/paystack", "leadthur_forward_failed", {
    event: params.event ?? null,
    reference: params.reference ?? null,
    targetHost: url.host,
    status: lastStatus,
    error: lastError,
  });
  return {
    configured: true,
    ok: false,
    status: lastStatus,
    attempts: attemptsMade,
    error: lastError,
  };
}
