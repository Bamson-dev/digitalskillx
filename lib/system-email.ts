import "server-only";
import type { Json } from "@/types/database";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email";
import { isSyntheticTestRecipient } from "@/lib/email/synthetic-recipient";

export type SystemEmailType =
  | "welcome"
  | "payment_receipt"
  | "course_completion_certificate"
  | "idle_reminder"
  | "progress_milestone"
  | "course_enrollment"
  | "paystack_course_access"
  | "bachs_course_access"
  | "checkout_abandon_reminder";

export type SendSystemEmailParams = {
  type: SystemEmailType;
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
  payload?: Record<string, Json>;
  attachments?: Array<{
    filename: string;
    content: Buffer;
    contentType?: string;
  }>;
  /**
   * Purchase linkage for delivery monitoring (lib/purchase-email). When set
   * for a purchase email type, the send is recorded as a logical delivery
   * (attempt, Resend message id, retry schedule) instead of only logging
   * failures. Callers without a transaction reference are unaffected.
   */
  purchase?: {
    transactionReference: string;
    courseId?: string | null;
    studentId?: string | null;
  };
};

const PURCHASE_TRACKED_TYPES: ReadonlySet<SystemEmailType> = new Set([
  "paystack_course_access",
  "bachs_course_access",
  "payment_receipt",
  // Certificate issuance emails are tracked under the stable key
  // `cert:<certificate_id>` (see lib/purchase-email/engine.ts).
  "course_completion_certificate",
]);

async function logSystemEmailFailure(params: SendSystemEmailParams, message: string) {
  try {
    const admin = await createAdminClientAsync();
    await admin.from("system_email_failures").insert({
      email_type: params.type,
      recipient: params.to,
      subject: params.subject,
      payload: (params.payload ?? {}) as Json,
      error_message: message,
    });
  } catch (logError) {
    console.error("[system-email] could not log failure:", logError);
  }
}

/** Send a system email; log failures for retry without throwing. */
export async function sendSystemEmail(params: SendSystemEmailParams) {
  if (isSyntheticTestRecipient(params.to)) {
    console.warn(`[system-email] ${params.type} skipped synthetic test recipient ${params.to}`);
    return { sent: false as const, skipped: true as const, error: "synthetic_test_recipient" };
  }

  // Purchase emails go through the delivery-monitoring layer so acceptance,
  // delivery, bounces and suppressions are recorded per transaction. If the
  // monitoring layer itself is unavailable (e.g. migration not applied yet),
  // fall back to the plain send below — monitoring must never block email.
  if (params.purchase?.transactionReference && PURCHASE_TRACKED_TYPES.has(params.type)) {
    try {
      const { sendPurchaseEmailViaMonitor } = await import("@/lib/purchase-email/send-path");
      const tracked = await sendPurchaseEmailViaMonitor({
        transactionReference: params.purchase.transactionReference,
        emailType: params.type as
          | "paystack_course_access"
          | "bachs_course_access"
  | "bachs_course_access"
          | "payment_receipt"
          | "course_completion_certificate",
        recipient: params.to,
        courseId: params.purchase.courseId ?? null,
        studentId: params.purchase.studentId ?? null,
        preRendered: {
          to: params.to,
          subject: params.subject,
          html: params.html,
          replyTo: params.replyTo,
          attachments: params.attachments,
        },
      });
      if (tracked.sent) {
        return { sent: true as const, messageId: tracked.messageId };
      }
      if (tracked.reason === "already_delivered") {
        // The provider already confirmed delivery of this logical email.
        return { sent: true as const, messageId: tracked.delivery.provider_message_id ?? undefined };
      }
      const message =
        tracked.reason === "suppressed"
          ? "Recipient suppressed by email provider."
          : tracked.reason === "bounced"
            ? "Recipient address previously bounced."
            : tracked.reason === "claim_lost"
              ? "Purchase email send already in progress."
              : (tracked.error ?? "Email send failed.");
      console.error(`[system-email] ${params.type} not sent for ${params.to}:`, message);
      await logSystemEmailFailure(params, message);
      return { sent: false as const, error: message };
    } catch (monitorError) {
      console.error(
        "[system-email] purchase email monitoring unavailable; sending directly:",
        monitorError instanceof Error ? monitorError.message : monitorError,
      );
    }
  }

  const result = await sendEmail({
    to: params.to,
    subject: params.subject,
    html: params.html,
    replyTo: params.replyTo,
    attachments: params.attachments,
  });

  if ("skipped" in result && result.skipped) {
    const message =
      result.error instanceof Error ? result.error.message : "Email delivery is not configured.";
    console.error(`[system-email] ${params.type} skipped for ${params.to}:`, message);
    await logSystemEmailFailure(params, message);
    return { sent: false as const, skipped: true as const, error: message };
  }

  if ("error" in result && result.error) {
    const message =
      result.error instanceof Error ? result.error.message : String(result.error);
    console.error(`[system-email] ${params.type} failed for ${params.to}:`, message);
    await logSystemEmailFailure(params, message);
    return { sent: false as const, error: message };
  }

  return { sent: true as const, messageId: "messageId" in result ? result.messageId : undefined };
}
