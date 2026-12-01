"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import {
  regenerateCertificatePdf,
  resendCertificateNotification,
  revokeCertificate,
} from "@/lib/certificates-admin";
import { issueCertificate } from "@/lib/certificates";
import { logAudit } from "@/lib/audit";
import type { Json } from "@/types/database";

function back(msg: string, ok = true): never {
  revalidatePath("/admin/certificates");
  redirect(`/admin/certificates?${ok ? "msg" : "err"}=${encodeURIComponent(msg)}`);
}

const ERROR_MESSAGES: Record<string, string> = {
  certificate_not_found: "Certificate not found.",
  certificate_revoked: "That certificate has been revoked.",
  already_revoked: "That certificate is already revoked.",
  already_delivered: "The certificate email was already confirmed delivered. No duplicate was sent.",
  recipient_suppressed:
    "Resend has suppressed this recipient. The email was not sent; the student's dashboard access is preserved — use an alternative contact route.",
  recipient_bounced:
    "The certificate email previously bounced. Confirm the address with the student before resending.",
};

function fail(error: string): never {
  back(ERROR_MESSAGES[error] ?? `Action refused: ${error}`, false);
}

export async function resendCertificateEmailAction(formData: FormData) {
  await requireAdmin();
  const certificateId = String(formData.get("certificate_id") ?? "").trim();
  if (!certificateId) back("Invalid certificate.", false);
  const result = await resendCertificateNotification(certificateId);
  if (result.ok) back("Certificate notification resent and tracked. Delivery will be confirmed by Resend events.");
  fail(result.error);
}

export async function revokeCertificateAction(formData: FormData) {
  await requireAdmin();
  const certificateId = String(formData.get("certificate_id") ?? "").trim();
  if (!certificateId) back("Invalid certificate.", false);
  const result = await revokeCertificate(certificateId);
  if (result.ok) back("Certificate revoked. Verification now shows it as revoked.");
  fail(result.error);
}

export async function regenerateCertificateAction(formData: FormData) {
  await requireAdmin();
  const certificateId = String(formData.get("certificate_id") ?? "").trim();
  if (!certificateId) back("Invalid certificate.", false);
  const result = await regenerateCertificatePdf(certificateId);
  if (result.ok) {
    back(`Certificate PDF regenerated from the preserved record (${result.pdfBytes} bytes). Number, dates and identity unchanged.`);
  }
  fail(result.error);
}

/** Issue a missing certificate for a qualified student (same issuance path as completion). */
export async function issueMissingCertificateAction(formData: FormData) {
  await requireAdmin();
  const studentId = String(formData.get("student_id") ?? "").trim();
  const courseId = String(formData.get("course_id") ?? "").trim();
  if (!studentId || !courseId) back("Invalid student or course.", false);
  const cert = await issueCertificate({ studentId, courseId, sendEmail: true });
  if (!cert) back("Could not issue the certificate (profile or course missing).", false);
  await logAudit({
    action: "certificate_issued_manual",
    targetType: "certificate",
    targetId: cert.id,
    metadata: { certificateNumber: cert.certificate_number, studentId, courseId } as Json,
  });
  back(`Certificate ${cert.certificate_number} issued and emailed.`);
}
