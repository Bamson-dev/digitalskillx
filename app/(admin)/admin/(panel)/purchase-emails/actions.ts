"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { resendPurchaseAccessEmail } from "@/lib/purchase-email/server";

function back(msg: string, ok = true): never {
  revalidatePath("/admin/purchase-emails");
  redirect(`/admin/purchase-emails?${ok ? "msg" : "err"}=${encodeURIComponent(msg)}`);
}

const ERROR_MESSAGES: Record<string, string> = {
  transaction_not_found: "No transaction found for that reference.",
  not_a_course_purchase: "That transaction is not a course purchase.",
  verification_unavailable: "Paystack verification is unavailable right now. Nothing was sent.",
  payment_not_verified: "Paystack does not confirm a successful payment for this reference. Nothing was sent.",
  amount_mismatch: "The verified Paystack amount does not match the transaction record. Nothing was sent.",
  enrolment_missing: "The student has no enrolment for this course yet. Run the monitor/repair first.",
  already_delivered: "The purchase email was already confirmed delivered. No duplicate was sent.",
  recipient_suppressed: "Resend has suppressed this recipient. The email was not sent; help the student with an alternative contact route.",
  recipient_bounced: "The original email bounced. Confirm the address with the student before resending.",
  delivery_in_progress: "The original email is still in delivery. No duplicate was sent.",
  delivery_unconfirmed: "The original email's delivery could not be confirmed or ruled out. No duplicate was sent.",
  claim_lost: "Another send for this purchase is already in progress.",
  render_failed: "The access email could not be prepared (missing profile or course).",
  send_failed: "The resend was rejected by the email provider; it has been scheduled for automatic retry.",
};

/** Manual "Resend Purchase Email" — all guards live in lib/purchase-email. */
export async function resendPurchaseEmailAction(formData: FormData) {
  const admin = await requireAdmin();
  const reference = String(formData.get("transaction_reference") ?? "").trim();
  if (!reference || reference.length > 120) back("Invalid transaction reference.", false);
  const result = await resendPurchaseAccessEmail(reference, { actor: admin.id });
  if (result.ok) {
    back("Purchase access email resent and tracked. Delivery will be confirmed by Resend events.");
  }
  back(ERROR_MESSAGES[result.error] ?? `Resend refused: ${result.error}`, false);
}
