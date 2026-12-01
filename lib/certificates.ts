import "server-only";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import {
  reconcileOrphanCertificatesForEmail,
  resolveCanonicalStudentId,
} from "@/lib/admin-student-onboarding";
import { notify } from "@/lib/notifications";
import { sendCertificateIssuedEmail } from "@/lib/system-email-triggers";
import { resolveCertificateTemplateKey } from "@/lib/certificate-template-resolve";
import {
  certificateRecipientName,
  issueCertificateCore,
  type CertDb,
  type IssueCertificateDeps,
} from "@/lib/certificates-core";
import type { Certificate } from "@/types/database";

export { generateCertificateNumber, certificateRecipientName } from "@/lib/certificates-core";

async function emailCertificate(params: {
  studentId: string;
  courseId: string;
  certificateId: string;
  certificateNumber: string;
  recipientName: string;
  email: string;
  courseTitle: string;
  issuedAt: string;
  completedAt?: string | null;
}) {
  return sendCertificateIssuedEmail({
    studentId: params.studentId,
    courseId: params.courseId,
    certificateId: params.certificateId,
    certificateNumber: params.certificateNumber,
    fullName: params.recipientName,
    email: params.email,
    courseTitle: params.courseTitle,
    issuedAt: params.issuedAt,
    completedAt: params.completedAt,
  });
}

function buildIssueDeps(): IssueCertificateDeps {
  return {
    resolveCanonicalStudentId: async (db, params) =>
      resolveCanonicalStudentId(db as never, params),
    reconcileOrphanCertificates: async (db, params) => {
      await reconcileOrphanCertificatesForEmail(db as never, params);
    },
    resolveTemplateKey: async (db, courseId) => resolveCertificateTemplateKey(db as never, courseId),
    notify: async (params) => {
      await notify({
        studentId: params.studentId,
        type: params.type as "certificate_issued",
        title: params.title,
        message: params.message,
        linkUrl: params.linkUrl,
      });
    },
    sendIssuedEmail: async (params) => emailCertificate(params),
  };
}

/**
 * Issue a certificate for a student+course (idempotent). Sends email with PDF
 * attachment and in-app notification when sendEmail is true (default).
 * The logic lives in lib/certificates-core.ts (framework-free, tested).
 */
export async function issueCertificate(params: {
  studentId: string;
  courseId: string;
  completedAt?: string;
  recipientName?: string;
  sendEmail?: boolean;
  /** When true, email even if the certificate already exists (admin resend). */
  resendEmail?: boolean;
}): Promise<Certificate | null> {
  const admin = await createAdminClientAsync();
  const cert = await issueCertificateCore(admin as unknown as CertDb, buildIssueDeps(), params);
  return cert as Certificate | null;
}

/** Update the printed name on a certificate without resending email. */
export async function updateCertificateRecipientName(params: {
  certificateId: string;
  recipientName: string;
}) {
  const admin = await createAdminClientAsync();
  const name = params.recipientName.trim();
  if (!name) throw new Error("Recipient name is required.");

  const { data: cert, error } = await admin
    .from("certificates")
    .update({ recipient_name: name })
    .eq("id", params.certificateId)
    .select("id, student_id, course_id")
    .single();

  if (error) throw new Error(error.message);
  if (!cert) throw new Error("Certificate not found.");
  return cert;
}

/** Resend certificate email with PDF; optionally update the printed name first. */
export async function reissueCertificate(params: {
  certificateId: string;
  recipientName?: string;
}) {
  const admin = await createAdminClientAsync();

  const withPath =
    "id, student_id, course_id, learning_path_id, certificate_number, issued_at, recipient_name, is_valid";
  const base = "id, student_id, course_id, certificate_number, issued_at, recipient_name, is_valid";
  let certQuery = await admin.from("certificates").select(withPath).eq("id", params.certificateId).maybeSingle();
  if (certQuery.error && /learning_path_id|does not exist|could not find/i.test(certQuery.error.message)) {
    certQuery = await admin.from("certificates").select(base).eq("id", params.certificateId).maybeSingle();
  }
  const cert = certQuery.data
    ? {
        ...certQuery.data,
        learning_path_id:
          "learning_path_id" in certQuery.data
            ? (certQuery.data as { learning_path_id?: string | null }).learning_path_id ?? null
            : null,
      }
    : null;

  if (!cert) throw new Error("Certificate not found.");
  if (!cert.is_valid) throw new Error("This certificate is no longer valid.");

  const { data: profile } = await admin
    .from("profiles")
    .select("full_name, email")
    .eq("id", cert.student_id)
    .maybeSingle();
  if (!profile?.email) throw new Error("Student profile not found.");

  let subjectTitle = "your course";
  if (cert.course_id) {
    const { data: course } = await admin.from("courses").select("title").eq("id", cert.course_id).maybeSingle();
    subjectTitle = course?.title ?? "your course";
  } else if (cert.learning_path_id) {
    const { data: path } = await admin
      .from("learning_paths")
      .select("title")
      .eq("id", cert.learning_path_id)
      .maybeSingle();
    subjectTitle = path?.title ?? "your learning path";
  }

  const recipientName = certificateRecipientName({
    recipientName: params.recipientName ?? cert.recipient_name,
    profileFullName: profile.full_name,
    email: profile.email,
  });

  if (recipientName !== cert.recipient_name) {
    await admin.from("certificates").update({ recipient_name: recipientName }).eq("id", cert.id);
  }

  const { data: fullCert } = await admin
    .from("certificates")
    .select("completed_at")
    .eq("id", cert.id)
    .maybeSingle();
  const emailResult = await emailCertificate({
    studentId: cert.student_id,
    courseId: cert.course_id ?? cert.learning_path_id ?? cert.id,
    certificateId: cert.id,
    certificateNumber: cert.certificate_number,
    recipientName,
    email: profile.email,
    courseTitle: subjectTitle,
    issuedAt: cert.issued_at,
    completedAt: fullCert?.completed_at ?? null,
  });

  return { recipientName, emailResult };
}
