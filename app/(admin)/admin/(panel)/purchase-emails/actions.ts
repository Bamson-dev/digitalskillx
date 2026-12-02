"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { recoverPurchaseAccessEmail, resendPurchaseAccessEmail } from "@/lib/purchase-email/server";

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

const RECOVERY_ERROR_MESSAGES: Record<string, string> = {
  verification_required: "Confirm both verifications first: the payment and the customer's identity must be verified through private support before the email can be changed.",
  invalid_email: "The alternative email address is not valid.",
  email_unchanged: "The alternative email is the same as the registered email. Nothing was changed.",
  email_in_use: "That email already belongs to another student account. Nothing was changed.",
  already_recovered: "This purchase was already recovered to an alternative email once. A second change needs the owner's decision.",
  recovery_unavailable: "Account recovery is not available in this context. Nothing was changed.",
  account_update_failed: "The login email could not be updated. Nothing was emailed; check the account and try again.",
  already_delivered: "The original access email was confirmed delivered. No change is needed.",
  delivery_in_progress: "The original email is still in delivery. No change was made.",
  delivery_unconfirmed: "The original email's delivery could not be confirmed or ruled out. No change was made.",
};

/**
 * Alternative-email account recovery — for buyers whose registered email
 * bounced or was suppressed. Support verifies payment + identity privately,
 * attests both here, and the engine re-verifies the payment with Paystack
 * before moving the login email and sending a fresh access email to the new
 * address. The old address is never emailed again.
 */
export async function recoverPurchaseEmailAction(formData: FormData) {
  const admin = await requireAdmin();
  const reference = String(formData.get("transaction_reference") ?? "").trim();
  const newEmail = String(formData.get("new_email") ?? "").trim();
  if (!reference || reference.length > 120) back("Invalid transaction reference.", false);
  if (!newEmail || newEmail.length > 200) back("Invalid alternative email.", false);
  const result = await recoverPurchaseAccessEmail(reference, {
    newEmail,
    actor: admin.id,
    paymentVerified: formData.get("payment_verified") === "on",
    identityVerified: formData.get("identity_verified") === "on",
  });
  if (result.ok) {
    back("Account recovered: the login email was updated and a fresh access email was sent to the new address. Delivery will be confirmed by Resend events.");
  }
  if (result.emailChanged) {
    back(`The login email WAS updated, but the fresh access email could not be sent yet (${result.error}). It is queued for automatic retry to the new address.`, false);
  }
  back(RECOVERY_ERROR_MESSAGES[result.error] ?? ERROR_MESSAGES[result.error] ?? `Recovery refused: ${result.error}`, false);
}
