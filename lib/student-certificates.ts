import "server-only";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import {
  reconcileOrphanCertificatesForEmail,
  syncStudentCourseAccess,
} from "@/lib/admin-student-onboarding";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { isImpersonatingStudent } from "@/lib/impersonation";
import {
  loadPendingCertificates,
  loadStudentCertificateById,
  loadStudentCertificates,
  type CertDb,
  type PendingCertificate,
  type StudentCertificateDetail,
  type StudentCertificateRow,
} from "@/lib/student-certificates-core";

export type { PendingCertificate, StudentCertificateDetail, StudentCertificateRow };

async function assertOwnStudentAccess(studentId: string) {
  const supabase = createClient();
  await supabase.auth.getSession();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated.");
  if (user.id !== studentId && !(await isImpersonatingStudent(user.id, studentId))) throw new Error("Forbidden.");
}

/**
 * Resolve the canonical student id for the signed-in user through the
 * existing identity helpers, and run the orphan-certificate reconciliation so
 * a certificate issued under a duplicate/legacy id is re-owned before lookup.
 */
async function resolveTargetStudentId(studentId: string) {
  await bootstrapRuntimeSecrets();
  const admin = await createAdminClientAsync(createClient());

  const { data: profile } = await admin
    .from("profiles")
    .select("email, full_name")
    .eq("id", studentId)
    .maybeSingle();

  const targetStudentId = await syncStudentCourseAccess(admin, {
    authUserId: studentId,
    profileEmail: profile?.email,
  });

  if (profile?.email) {
    await reconcileOrphanCertificatesForEmail(admin, {
      authUserId: targetStudentId,
      email: profile.email.trim().toLowerCase(),
    });
  }

  return { admin, targetStudentId, profile };
}

/** Load certificates for the signed-in student (service role after auth check). */
export async function getStudentCertificates(studentId: string): Promise<StudentCertificateRow[]> {
  await assertOwnStudentAccess(studentId);
  const { admin, targetStudentId, profile } = await resolveTargetStudentId(studentId);
  return loadStudentCertificates(admin as unknown as CertDb, {
    studentId: targetStudentId,
    profileFullName: profile?.full_name,
    profileEmail: profile?.email,
  });
}

/** Load one certificate for the signed-in student after ID sync. */
export async function getStudentCertificateById(
  studentId: string,
  certificateId: string,
): Promise<StudentCertificateDetail | null> {
  await assertOwnStudentAccess(studentId);
  const { admin, targetStudentId, profile } = await resolveTargetStudentId(studentId);
  return loadStudentCertificateById(admin as unknown as CertDb, {
    studentId: targetStudentId,
    certificateId,
    profileFullName: profile?.full_name,
    profileEmail: profile?.email,
  });
}

/**
 * Completed (system-judged) certificate-enabled courses with no certificate
 * record yet — shown to the student as an honest "pending" state.
 */
export async function getStudentPendingCertificates(
  studentId: string,
): Promise<PendingCertificate[]> {
  await assertOwnStudentAccess(studentId);
  const { admin, targetStudentId } = await resolveTargetStudentId(studentId);
  return loadPendingCertificates(admin as unknown as CertDb, { studentId: targetStudentId });
}
