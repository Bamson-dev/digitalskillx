/**
 * Certificate reconciliation core — framework-free with injected side effects
 * (same pattern as lib/purchase-email/engine.ts), so the offline certification
 * suite runs the exact production logic.
 *
 * For every certificate-enabled course it compares three sets:
 *   enrolled  — enrolments on certificate-enabled courses
 *   eligible  — system-judged complete (enrollments.completed_at set by the
 *               unchanged completion rule: lessons >= required % AND all
 *               quizzes passed)
 *   certified — existing certificate records
 *
 * Repairs, in order:
 *   1. Eligible students with no certificate get one through the existing
 *      issuance function (which is itself idempotent and preserves the
 *      eligibility rule — reconciliation never invents eligibility).
 *   2. Existing certificates with a blank printed name are repaired from the
 *      student profile (number, dates and owner never change).
 *   3. Every valid certificate whose notification email was never tracked as
 *      delivered by the monitor (no logical record under `cert:<id>`) is owed
 *      exactly ONE corrected notification, sent through the tracked path —
 *      suppression-respecting, and marked by the monitor record it creates,
 *      so reruns skip it. Records already delivered count as delivered;
 *      bounced/suppressed count as bounced/suppressed and are never resent.
 */

export type ReconcileDb = { from(table: string): any };

export type CertificateReconcileDeps = {
  issueCertificate: (params: {
    studentId: string;
    courseId: string;
    completedAt?: string;
    sendEmail: boolean;
  }) => Promise<{ id: string; certificate_number: string } | null>;
  /** Send the (corrected) certificate notification through the tracked path. */
  sendNotification: (cert: {
    id: string;
    studentId: string;
    courseId: string;
  }) => Promise<{ sent: boolean; error?: string }>;
  sleep: (ms: number) => Promise<void>;
};

export type CertificateReconcileReport = {
  dryRun: boolean;
  enrolled: number;
  eligible: number;
  alreadyValid: number;
  created: number;
  repaired: number;
  notificationsOwed: number;
  emailed: number;
  delivered: number;
  bouncedSuppressed: number;
  unresolved: Array<{ studentId: string; courseId: string; reason: string }>;
};

/** Sequential pacing between sends (~150ms, same as the announcement fix). */
export const RECONCILE_SEND_PACE_MS = 150;

type CertRow = {
  id: string;
  student_id: string;
  course_id: string;
  certificate_number: string;
  is_valid: boolean;
  recipient_name: string | null;
};

export async function runCertificateReconcile(
  db: ReconcileDb,
  deps: CertificateReconcileDeps,
  opts: { apply: boolean },
): Promise<CertificateReconcileReport> {
  const report: CertificateReconcileReport = {
    dryRun: !opts.apply,
    enrolled: 0,
    eligible: 0,
    alreadyValid: 0,
    created: 0,
    repaired: 0,
    notificationsOwed: 0,
    emailed: 0,
    delivered: 0,
    bouncedSuppressed: 0,
    unresolved: [],
  };

  const { data: courses } = await db
    .from("courses")
    .select("id, title")
    .eq("certificate_enabled", true);
  const courseIds = ((courses ?? []) as Array<{ id: string }>).map((c) => c.id);
  if (!courseIds.length) return report;

  const { data: enrolments } = await db
    .from("enrollments")
    .select("student_id, course_id, completed_at")
    .in("course_id", courseIds);
  const enrolmentRows = (enrolments ?? []) as Array<{
    student_id: string;
    course_id: string;
    completed_at: string | null;
  }>;
  report.enrolled = enrolmentRows.length;
  const eligible = enrolmentRows.filter((e) => e.completed_at);
  report.eligible = eligible.length;

  const { data: certs } = await db
    .from("certificates")
    .select("id, student_id, course_id, certificate_number, is_valid, recipient_name")
    .in("course_id", courseIds);
  const certRows = (certs ?? []) as CertRow[];
  const certByKey = new Map(certRows.map((c) => [`${c.student_id}:${c.course_id}`, c]));

  const validCerts: CertRow[] = [];
  for (const e of eligible) {
    const key = `${e.student_id}:${e.course_id}`;
    const existing = certByKey.get(key);
    if (existing?.is_valid) {
      report.alreadyValid += 1;
      validCerts.push(existing);
      continue;
    }
    if (existing && !existing.is_valid) {
      // Revoked on purpose — never re-issue over a revocation.
      report.unresolved.push({ studentId: e.student_id, courseId: e.course_id, reason: "certificate_revoked" });
      continue;
    }
    if (!opts.apply) {
      report.created += 1; // would create
      continue;
    }
    const cert = await deps.issueCertificate({
      studentId: e.student_id,
      courseId: e.course_id,
      completedAt: e.completed_at ?? undefined,
      sendEmail: false, // notification handled (and tracked) below, once
    });
    if (cert) {
      report.created += 1;
      const created: CertRow = {
        id: cert.id,
        student_id: e.student_id,
        course_id: e.course_id,
        certificate_number: cert.certificate_number,
        is_valid: true,
        recipient_name: null,
      };
      certByKey.set(key, created);
      validCerts.push(created);
    } else {
      report.unresolved.push({ studentId: e.student_id, courseId: e.course_id, reason: "issuance_failed" });
    }
  }

  // Repair blank printed names on existing valid certificates.
  for (const cert of validCerts) {
    if (cert.recipient_name?.trim()) continue;
    const { data: profile } = await db
      .from("profiles")
      .select("full_name")
      .eq("id", cert.student_id)
      .maybeSingle();
    const name = profile?.full_name?.trim();
    if (!name) continue;
    if (opts.apply) {
      await db.from("certificates").update({ recipient_name: name }).eq("id", cert.id);
    }
    report.repaired += 1;
  }

  // Corrected notifications: exactly one per valid certificate whose email
  // was never tracked as delivered (no monitor record under cert:<id>).
  let firstSend = true;
  for (const cert of validCerts) {
    const { data: delivery } = await db
      .from("purchase_email_deliveries")
      .select("status, attempt_count")
      .eq("transaction_reference", `cert:${cert.id}`)
      .eq("email_type", "course_completion_certificate")
      .maybeSingle();
    if (delivery) {
      if (delivery.status === "delivered") report.delivered += 1;
      else if (delivery.status === "bounced" || delivery.status === "suppressed") {
        report.bouncedSuppressed += 1;
      }
      // Any other tracked status: the monitor owns it (in flight / retrying /
      // flagged) — never send a second copy from reconciliation.
      continue;
    }
    report.notificationsOwed += 1;
    if (!opts.apply) continue;
    if (!firstSend) await deps.sleep(RECONCILE_SEND_PACE_MS);
    firstSend = false;
    const result = await deps.sendNotification({
      id: cert.id,
      studentId: cert.student_id,
      courseId: cert.course_id,
    });
    if (result.sent) {
      report.emailed += 1;
    } else if (result.error === "recipient_suppressed") {
      report.bouncedSuppressed += 1;
    } else {
      report.unresolved.push({
        studentId: cert.student_id,
        courseId: cert.course_id,
        reason: result.error ?? "notification_failed",
      });
    }
  }

  return report;
}
