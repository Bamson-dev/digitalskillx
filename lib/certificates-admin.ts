import "server-only";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { loadCertificateById } from "@/lib/certificate-verify-core";
import { loadDelivery } from "@/lib/purchase-email/engine";
import { generateCertificatePdfBuffer } from "@/lib/certificate-pdf";
import { certificateVerifyUrl } from "@/lib/certificate-design";
import { logAudit } from "@/lib/audit";
import type { Json } from "@/types/database";

/**
 * Admin certificate management data + guarded actions.
 *
 * Eligibility is the system's own judgement, unchanged: an enrolment whose
 * completed_at is set (lessons >= required_completion_pct AND all quizzes
 * passed, evaluated by lib/course-completion.ts) on a certificate-enabled
 * course. Email delivery status comes from the purchase-email monitor
 * (logical key `cert:<certificate_id>`).
 */

type Db = { from(table: string): any };

async function adminDb(): Promise<Db> {
  const admin = await createAdminClientAsync();
  return admin as unknown as Db;
}

export type CertificateOverview = {
  enrolled: number;
  eligible: number;
  issued: number;
  pending: number;
  valid: number;
  revoked: number;
  emailed: number;
  delivered: number;
  bounced: number;
  suppressed: number;
  failed: number;
  flagged: number;
};

export type AdminCertificateRow = {
  id: string;
  certificateNumber: string;
  recipientName: string;
  studentEmail: string | null;
  courseTitle: string | null;
  issuedAt: string;
  completedAt: string | null;
  isValid: boolean;
  emailStatus: string | null;
  emailAttempts: number;
  emailError: string | null;
};

export type QualifiedWithoutCertificate = {
  studentId: string;
  studentName: string;
  studentEmail: string | null;
  courseId: string;
  courseTitle: string;
  completedAt: string;
};

async function certEnabledCourseIds(db: Db): Promise<Map<string, string>> {
  const { data } = await db.from("courses").select("id, title").eq("certificate_enabled", true);
  return new Map<string, string>((data ?? []).map((c: any) => [c.id as string, c.title as string]));
}

/** Completed enrolments on certificate-enabled courses (system-judged eligible). */
async function eligibleEnrolments(db: Db) {
  const courses = await certEnabledCourseIds(db);
  if (!courses.size) return { courses, rows: [] as Array<{ student_id: string; course_id: string; completed_at: string }> };
  const { data } = await db
    .from("enrollments")
    .select("student_id, course_id, completed_at")
    .in("course_id", [...courses.keys()])
    .not("completed_at", "is", null);
  return { courses, rows: (data ?? []) as Array<{ student_id: string; course_id: string; completed_at: string }> };
}

export async function certificateOverview(): Promise<CertificateOverview> {
  const db = await adminDb();
  const empty: CertificateOverview = {
    enrolled: 0,
    eligible: 0,
    issued: 0,
    pending: 0,
    valid: 0,
    revoked: 0,
    emailed: 0,
    delivered: 0,
    bounced: 0,
    suppressed: 0,
    failed: 0,
    flagged: 0,
  };
  try {
    const courses = await certEnabledCourseIds(db);
    const courseIds = [...courses.keys()];
    const [{ count: enrolled }, { rows: eligible }, { data: certs }, { data: deliveries }] =
      await Promise.all([
        courseIds.length
          ? db.from("enrollments").select("id", { count: "exact", head: true }).in("course_id", courseIds)
          : Promise.resolve({ count: 0 }),
        eligibleEnrolments(db),
        db.from("certificates").select("id, is_valid").not("course_id", "is", null),
        db
          .from("purchase_email_deliveries")
          .select("status, attempt_count, flagged_for_intervention")
          .eq("email_type", "course_completion_certificate"),
      ]);
    const certRows = (certs ?? []) as Array<{ id: string; is_valid: boolean }>;
    const eligibleKeys = new Set(eligible.map((e) => `${e.student_id}:${e.course_id}`));
    const { data: certKeys } = certRows.length
      ? await db.from("certificates").select("student_id, course_id").not("course_id", "is", null)
      : { data: [] };
    const heldKeys = new Set(
      ((certKeys ?? []) as Array<{ student_id: string; course_id: string }>).map(
        (c) => `${c.student_id}:${c.course_id}`,
      ),
    );
    const pending = [...eligibleKeys].filter((k) => !heldKeys.has(k)).length;
    const emailRows = (deliveries ?? []) as Array<{
      status: string;
      attempt_count: number;
      flagged_for_intervention: boolean;
    }>;
    const by = (s: string) => emailRows.filter((r) => r.status === s).length;
    return {
      enrolled: enrolled ?? 0,
      eligible: eligibleKeys.size,
      issued: certRows.length,
      pending,
      valid: certRows.filter((c) => c.is_valid).length,
      revoked: certRows.filter((c) => !c.is_valid).length,
      emailed: emailRows.filter((r) => r.attempt_count > 0).length,
      delivered: by("delivered"),
      bounced: by("bounced"),
      suppressed: by("suppressed"),
      failed: by("failed"),
      flagged: emailRows.filter((r) => r.flagged_for_intervention).length,
    };
  } catch {
    return empty;
  }
}

export async function listAdminCertificates(limit = 200): Promise<AdminCertificateRow[]> {
  const db = await adminDb();
  const { data: certs } = await db
    .from("certificates")
    .select("id, student_id, course_id, certificate_number, issued_at, completed_at, is_valid, recipient_name")
    .not("course_id", "is", null)
    .order("issued_at", { ascending: false })
    .limit(limit);
  const rows = (certs ?? []) as Array<any>;
  if (!rows.length) return [];

  const studentIds = [...new Set(rows.map((r) => r.student_id))];
  const courseIds = [...new Set(rows.map((r) => r.course_id).filter(Boolean))];
  const [{ data: profiles }, { data: courses }, { data: deliveries }] = await Promise.all([
    db.from("profiles").select("id, full_name, email").in("id", studentIds),
    courseIds.length ? db.from("courses").select("id, title").in("id", courseIds) : Promise.resolve({ data: [] }),
    db
      .from("purchase_email_deliveries")
      .select("transaction_reference, status, attempt_count, last_error")
      .eq("email_type", "course_completion_certificate")
      .in(
        "transaction_reference",
        rows.map((r) => `cert:${r.id}`),
      ),
  ]);
  const profileById = new Map<string, any>((profiles ?? []).map((p: any) => [p.id, p]));
  const titleById = new Map<string, string>((courses ?? []).map((c: any) => [c.id, c.title]));
  const deliveryByKey = new Map<string, any>(
    (deliveries ?? []).map((d: any) => [d.transaction_reference, d]),
  );

  return rows.map((r) => {
    const profile = profileById.get(r.student_id);
    const delivery = deliveryByKey.get(`cert:${r.id}`);
    return {
      id: r.id,
      certificateNumber: r.certificate_number,
      recipientName: r.recipient_name?.trim() || profile?.full_name?.trim() || "—",
      studentEmail: profile?.email ?? null,
      courseTitle: r.course_id ? (titleById.get(r.course_id) ?? null) : null,
      issuedAt: r.issued_at,
      completedAt: r.completed_at,
      isValid: r.is_valid,
      emailStatus: delivery?.status ?? null,
      emailAttempts: delivery?.attempt_count ?? 0,
      emailError: delivery?.last_error ?? null,
    };
  });
}

export async function listQualifiedWithoutCertificate(
  limit = 200,
): Promise<QualifiedWithoutCertificate[]> {
  const db = await adminDb();
  const { courses, rows: eligible } = await eligibleEnrolments(db);
  if (!eligible.length) return [];
  const { data: certs } = await db
    .from("certificates")
    .select("student_id, course_id")
    .not("course_id", "is", null);
  const held = new Set(
    ((certs ?? []) as Array<{ student_id: string; course_id: string }>).map(
      (c) => `${c.student_id}:${c.course_id}`,
    ),
  );
  const missing = eligible.filter((e) => !held.has(`${e.student_id}:${e.course_id}`)).slice(0, limit);
  if (!missing.length) return [];
  const studentIds = [...new Set(missing.map((m) => m.student_id))];
  const { data: profiles } = await db.from("profiles").select("id, full_name, email").in("id", studentIds);
  const profileById = new Map<string, any>((profiles ?? []).map((p: any) => [p.id, p]));
  return missing.map((m) => ({
    studentId: m.student_id,
    studentName: profileById.get(m.student_id)?.full_name?.trim() || "—",
    studentEmail: profileById.get(m.student_id)?.email ?? null,
    courseId: m.course_id,
    courseTitle: courses.get(m.course_id) ?? "Course",
    completedAt: m.completed_at,
  }));
}

/* ------------------------------------------------------------------------ */
/* Guarded actions (every one writes the audit log)                          */
/* ------------------------------------------------------------------------ */

/**
 * Resend the certificate notification email through the tracked path.
 * Refuses when the monitor shows the email already delivered, the recipient
 * suppressed, or the address previously bounced (confirm it with the student
 * first) — mirroring the purchase-email resend guards.
 */
export async function resendCertificateNotification(certificateId: string) {
  const db = await adminDb();
  const record = await loadCertificateById(db, certificateId);
  if (!record) return { ok: false as const, error: "certificate_not_found" };
  if (!record.isValid) return { ok: false as const, error: "certificate_revoked" };

  const delivery = await loadDelivery(db as never, `cert:${certificateId}`, "course_completion_certificate");
  if (delivery?.status === "delivered") return { ok: false as const, error: "already_delivered" };
  if (delivery?.status === "suppressed") return { ok: false as const, error: "recipient_suppressed" };
  if (delivery?.status === "bounced") return { ok: false as const, error: "recipient_bounced" };

  const { reissueCertificate } = await import("@/lib/certificates");
  try {
    await reissueCertificate({ certificateId });
  } catch (err) {
    return { ok: false as const, error: err instanceof Error ? err.message : "resend_failed" };
  }
  await logAudit({
    action: "certificate_email_resent",
    targetType: "certificate",
    targetId: certificateId,
    metadata: { certificateNumber: record.certificateNumber } as Json,
  });
  return { ok: true as const };
}

/** Revoke a certificate: verification and the student view show it revoked; PDFs are refused. */
export async function revokeCertificate(certificateId: string) {
  const db = await adminDb();
  const record = await loadCertificateById(db, certificateId);
  if (!record) return { ok: false as const, error: "certificate_not_found" };
  if (!record.isValid) return { ok: false as const, error: "already_revoked" };
  const { error } = await db
    .from("certificates")
    .update({ is_valid: false })
    .eq("id", certificateId)
    .eq("is_valid", true);
  if (error) return { ok: false as const, error: error.message };
  await logAudit({
    action: "certificate_revoked",
    targetType: "certificate",
    targetId: certificateId,
    metadata: { certificateNumber: record.certificateNumber } as Json,
  });
  return { ok: true as const };
}

/**
 * Regenerate a certificate's PDF. PDFs are rendered on demand from the
 * record, so regeneration re-renders from the preserved record (number,
 * dates and identity never change) and proves the render is clean.
 */
export async function regenerateCertificatePdf(certificateId: string) {
  const db = await adminDb();
  const record = await loadCertificateById(db, certificateId);
  if (!record) return { ok: false as const, error: "certificate_not_found" };
  if (!record.isValid) return { ok: false as const, error: "certificate_revoked" };
  const pdf = await generateCertificatePdfBuffer({
    recipientName: record.recipientName,
    courseTitle: record.subjectTitle,
    certificateNumber: record.certificateNumber,
    issuedAt: record.issuedAt,
    completedAt: record.completedAt,
    verifyUrl: certificateVerifyUrl(record.certificateNumber),
    kind: record.kind,
    creatorName: record.creatorName,
  });
  await logAudit({
    action: "certificate_regenerated",
    targetType: "certificate",
    targetId: certificateId,
    metadata: { certificateNumber: record.certificateNumber, pdfBytes: pdf.length } as Json,
  });
  return { ok: true as const, pdfBytes: pdf.length };
}
