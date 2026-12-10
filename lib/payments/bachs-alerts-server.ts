import "server-only";
import { sendEmail } from "@/lib/email";
import { siteUrl } from "@/lib/org";
import { secureLog } from "@/lib/secure-log";
import {
  sendBachsAlert,
  type BachsAlertInput,
} from "./bachs-alerts";

/**
 * Production wiring for Bachs owner alerts. The rate-limit map is
 * module-level, so it holds per server instance: webhook-failure
 * alerts stay capped at one per failure type per hour per instance,
 * and held/enrolment alerts dedupe per reference + reason.
 */
const lastSentAt = new Map<string, number>();

export async function alertBachsOwner(input: BachsAlertInput): Promise<void> {
  const result = await sendBachsAlert(
    {
      now: () => Date.now(),
      siteUrl: siteUrl(),
      lastSentAt,
      sendEmail: async (p) => {
        const r = await sendEmail({
          to: p.to,
          subject: p.subject,
          html: p.html,
          idempotencyKey: p.idempotencyKey,
          tags: p.tags,
        });
        if ("messageId" in r) return { messageId: r.messageId };
        if ("skipped" in r) return { skipped: true, error: r.error.message };
        return { error: r.error instanceof Error ? r.error.message : String(r.error) };
      },
    },
    input,
  );
  if (!result.sent && !result.suppressed) {
    secureLog("warn", "bachs/alerts", "alert_not_sent", {
      kind: input.kind,
      reason: input.reason,
      error: result.error ?? null,
    });
  }
}
