import "server-only";
import { getEmailSenderConfig } from "@/lib/platform-settings";
import { sendViaResend } from "@/lib/email/providers/resend";
import { isInternalRecipient, isSyntheticTestRecipient } from "@/lib/email/synthetic-recipient";
import { filterSuppressedRecipients } from "@/lib/email/suppression";
import type { SendEmailParams, SendEmailResult } from "@/lib/email/types";

export type { SendEmailParams, SendEmailResult } from "@/lib/email/types";

function hasSyntheticRecipient(to: string | string[]) {
  return (Array.isArray(to) ? to : [to]).some(isSyntheticTestRecipient);
}

/**
 * Send every transactional application email through Resend.
 * There is no ZeptoMail fallback. Delivery failures remain visible to callers
 * and durable outbox jobs retry through Resend using their idempotency keys.
 */
export async function sendEmail(params: SendEmailParams): Promise<SendEmailResult> {
  if (hasSyntheticRecipient(params.to)) {
    return { skipped: true, error: new Error("Skipped synthetic test recipient") };
  }
  // Internal addresses never receive customer email.
  if (!params.allowInternal) {
    const recipients = (Array.isArray(params.to) ? params.to : [params.to]).filter(
      (r) => !isInternalRecipient(r),
    );
    if (recipients.length === 0) {
      return { skipped: true, error: new Error("Skipped internal recipient") };
    }
    params = { ...params, to: Array.isArray(params.to) ? recipients : recipients[0] };
  }
  // Global suppression: bounced/complained/opted-out addresses receive
  // nothing further (recovery, agency/campaign, access, broadcasts).
  const { allowed, suppressed } = await filterSuppressedRecipients(params.to);
  if (allowed.length === 0) {
    return { skipped: true, error: new Error(`Suppressed recipient: ${suppressed.join(", ")}`) };
  }
  const sender = await getEmailSenderConfig();
  return sendViaResend({ ...params, to: Array.isArray(params.to) ? allowed : allowed[0] }, sender);
}
