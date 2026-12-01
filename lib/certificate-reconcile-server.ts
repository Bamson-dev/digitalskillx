import "server-only";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { issueCertificate } from "@/lib/certificates";
import { sendCertificateIssuedEmail } from "@/lib/system-email-triggers";
import { loadCertificateById } from "@/lib/certificate-verify-core";
import {
  runCertificateReconcile,
  type CertificateReconcileReport,
  type ReconcileDb,
} from "@/lib/certificate-reconcile";

/**
 * Production wiring for certificate reconciliation: issuance goes through the
 * existing issueCertificate (eligibility-preserving, idempotent), and the one
 * corrected notification per certificate goes through sendCertificateIssuedEmail,
 * which the monitor tracks under `cert:<certificate_id>`.
 */
export async function runCertificateReconcileServer(opts: {
  apply: boolean;
}): Promise<CertificateReconcileReport> {
  const admin = await createAdminClientAsync();
  const db = admin as unknown as ReconcileDb;

  return runCertificateReconcile(
    db,
    {
      issueCertificate: async (params) => {
        const cert = await issueCertificate(params);
        return cert ? { id: cert.id, certificate_number: cert.certificate_number } : null;
      },
      sendNotification: async (cert) => {
        const record = await loadCertificateById(db as never, cert.id);
        if (!record) return { sent: false, error: "certificate_not_found" };
        const { data: profile } = await admin
          .from("profiles")
          .select("email")
          .eq("id", cert.studentId)
          .maybeSingle();
        if (!profile?.email) return { sent: false, error: "student_email_missing" };
        const result = await sendCertificateIssuedEmail({
          studentId: cert.studentId,
          courseId: cert.courseId,
          certificateId: cert.id,
          certificateNumber: record.certificateNumber,
          fullName: record.recipientName,
          email: profile.email,
          courseTitle: record.subjectTitle,
          issuedAt: record.issuedAt,
          completedAt: record.completedAt,
          kind: record.kind,
          creatorName: record.creatorName,
        });
        if (result.sent) return { sent: true };
        return {
          sent: false,
          error:
            "error" in result && /suppress/i.test(String(result.error))
              ? "recipient_suppressed"
              : "error" in result
                ? String(result.error).slice(0, 200)
                : "notification_failed",
        };
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
    opts,
  );
}
