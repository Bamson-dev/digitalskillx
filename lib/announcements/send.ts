/**
 * Paced announcement email sender.
 *
 * Framework-free with injected side effects (same pattern as
 * lib/payment-recovery/engine.ts), so the exact production send loop is
 * unit-tested offline in scripts/certification/test-announcement-blast.mjs.
 *
 * Why this exists (2026-11-29 incident): the announcement action used to fire
 * every send at once with Promise.allSettled and count a recipient as "sent"
 * whenever the promise fulfilled. Resend accepts only 10 requests/second, so
 * a 62-recipient blast had 52 sends rejected with rate_limit_exceeded — and
 * because sendEmail returns { error } instead of throwing, every rejection
 * was still counted as sent. This helper therefore:
 *   - sends sequentially, ~150 ms apart (<= ~8 requests/second),
 *   - counts a recipient as accepted ONLY when the result has a messageId,
 *   - retries rate-limit rejections per recipient with exponential backoff,
 *   - passes a stable per-recipient idempotency key so a retry after an
 *     ambiguous failure cannot deliver a duplicate.
 */
import { createHash } from "node:crypto";
import type { SendEmailParams, SendEmailResult } from "@/lib/email/types";

export type AnnouncementEmailRecipient = {
  id: string;
  email: string;
};

export type AnnouncementEmailFailure = {
  recipientId: string;
  email: string;
  error: string;
  attempts: number;
};

export type AnnouncementEmailSkip = {
  recipientId: string;
  email: string;
  error: string;
};

export type AnnouncementEmailSummary = {
  attempted: number;
  accepted: number;
  failed: AnnouncementEmailFailure[];
  skipped: AnnouncementEmailSkip[];
};

export type AnnouncementEmailDeps = {
  send: (params: SendEmailParams) => Promise<SendEmailResult>;
  sleep?: (ms: number) => Promise<void>;
  /** Delay between recipients. Default 150 ms (~6.7 sends/second). */
  paceMs?: number;
  /** Total attempts per recipient (1 initial + retries). Default 4. */
  maxAttempts?: number;
  /** Backoff before retry 1, 2, 3… Default [1000, 2000, 4000]. */
  backoffMs?: number[];
};

export const ANNOUNCEMENT_PACE_MS = 150;
export const ANNOUNCEMENT_MAX_ATTEMPTS = 4;
export const ANNOUNCEMENT_BACKOFF_MS = [1000, 2000, 4000];

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Human-readable message for Error instances and Resend-style error objects. */
export function emailErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const e = error as { name?: unknown; message?: unknown };
    const message = typeof e.message === "string" ? e.message : "";
    const name = typeof e.name === "string" ? e.name : "";
    if (message && name && !message.includes(name)) return `${name}: ${message}`;
    if (message) return message;
    if (name) return name;
  }
  return String(error);
}

/** True when the provider rejected the send for rate limiting (Resend 429). */
export function isRateLimitEmailError(error: unknown): boolean {
  if (error && typeof error === "object") {
    const e = error as { name?: unknown; statusCode?: unknown; status?: unknown; code?: unknown };
    if (e.name === "rate_limit_exceeded") return true;
    if (e.statusCode === 429 || e.status === 429 || e.code === 429) return true;
  }
  const text = emailErrorMessage(error).toLowerCase();
  return text.includes("rate_limit") || text.includes("rate limit") || text.includes("too many requests");
}

/**
 * Stable idempotency key for one recipient of one announcement. The same
 * announcement re-sent (or retried) for the same recipient reuses the key,
 * so the provider deduplicates instead of delivering twice.
 */
export function announcementIdempotencyKey(params: {
  keySeed: string;
  subject: string;
  html: string;
  recipient: AnnouncementEmailRecipient;
}): string {
  const hash = createHash("sha256")
    .update(params.keySeed)
    .update("\n")
    .update(params.subject)
    .update("\n")
    .update(params.html)
    .update("\n")
    .update(params.recipient.id)
    .update("\n")
    .update(params.recipient.email.trim().toLowerCase())
    .digest("hex");
  return `announcement-${hash}`;
}

export async function sendAnnouncementEmails(
  params: {
    recipients: AnnouncementEmailRecipient[];
    subject: string;
    html: string;
    /** Stable identifier of the announcement/audience, part of the idempotency key. */
    keySeed: string;
  },
  deps: AnnouncementEmailDeps,
): Promise<AnnouncementEmailSummary> {
  const sleep = deps.sleep ?? defaultSleep;
  const paceMs = deps.paceMs ?? ANNOUNCEMENT_PACE_MS;
  const maxAttempts = Math.max(1, deps.maxAttempts ?? ANNOUNCEMENT_MAX_ATTEMPTS);
  const backoffMs = deps.backoffMs ?? ANNOUNCEMENT_BACKOFF_MS;

  const summary: AnnouncementEmailSummary = {
    attempted: params.recipients.length,
    accepted: 0,
    failed: [],
    skipped: [],
  };

  let first = true;
  for (const recipient of params.recipients) {
    if (!first && paceMs > 0) await sleep(paceMs);
    first = false;

    const idempotencyKey = announcementIdempotencyKey({
      keySeed: params.keySeed,
      subject: params.subject,
      html: params.html,
      recipient,
    });

    let attempts = 0;
    for (;;) {
      attempts += 1;
      let result: SendEmailResult;
      try {
        result = await deps.send({
          to: recipient.email,
          subject: params.subject,
          html: params.html,
          idempotencyKey,
        });
      } catch (err) {
        // sendEmail is contractually non-throwing, but never let one
        // recipient's exception abort the rest of the blast.
        result = { error: err };
      }

      if ("messageId" in result) {
        summary.accepted += 1;
        break;
      }

      if ("skipped" in result && result.skipped) {
        summary.skipped.push({
          recipientId: recipient.id,
          email: recipient.email,
          error: emailErrorMessage(result.error),
        });
        break;
      }

      const error = "error" in result ? result.error : new Error("Unknown email send failure");
      if (isRateLimitEmailError(error) && attempts < maxAttempts) {
        const delay = backoffMs[Math.min(attempts - 1, backoffMs.length - 1)] ?? 1000;
        await sleep(delay);
        continue;
      }

      summary.failed.push({
        recipientId: recipient.id,
        email: recipient.email,
        error: emailErrorMessage(error),
        attempts,
      });
      break;
    }
  }

  return summary;
}
