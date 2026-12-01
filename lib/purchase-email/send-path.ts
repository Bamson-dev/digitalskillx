import "server-only";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email";
import {
  sendPurchaseEmailTracked,
  type PurchaseEmailDeps,
  type PurchaseEmailType,
  type RenderedEmail,
  type TrackedSendResult,
} from "./engine";

/**
 * Minimal deps for the send path: the triggers already rendered the email, so
 * only the raw Resend send is needed here. The full worker deps (renderers,
 * Paystack verify, fulfilment) live in ./server to avoid import cycles —
 * lib/system-email imports this module, and this module must not import the
 * triggers or fulfilment layers.
 */
export function buildSendPathDeps(): PurchaseEmailDeps {
  return {
    now: () => Date.now(),
    sendEmail: async (params) => {
      const result = await sendEmail({
        to: params.to,
        subject: params.subject,
        html: params.html,
        idempotencyKey: params.idempotencyKey,
        replyTo: params.replyTo,
        attachments: params.attachments,
      });
      if ("messageId" in result) return { messageId: result.messageId };
      if ("skipped" in result && result.skipped) {
        return { skipped: true, error: result.error.message };
      }
      return {
        error:
          "error" in result && result.error instanceof Error
            ? result.error.message
            : String(("error" in result && result.error) ?? "Email send failed."),
      };
    },
    renderAccessEmail: async () => null,
    renderReceiptEmail: async () => null,
    verifyPaystack: async () => null,
    repairEnrolment: async () => ({ ok: false, error: "not_available_on_send_path" }),
    refulfilHeld: async () => ({ ok: false, error: "not_available_on_send_path" }),
    getResendEmailStatus: async () => null,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    audit: async () => undefined,
  };
}

/**
 * Send a purchase email through the delivery-monitoring layer. Ensures the
 * logical record exists first, records the attempt and the Resend message id,
 * and schedules a retry on failure.
 */
export async function sendPurchaseEmailViaMonitor(params: {
  transactionReference: string;
  emailType: PurchaseEmailType;
  recipient: string;
  courseId?: string | null;
  studentId?: string | null;
  preRendered: RenderedEmail;
}): Promise<TrackedSendResult> {
  const admin = await createAdminClientAsync();
  const db = admin as unknown as { from(table: string): any };
  return sendPurchaseEmailTracked(db, buildSendPathDeps(), params);
}
