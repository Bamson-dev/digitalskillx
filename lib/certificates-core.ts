/**
 * Certificate issuance core — framework-free with injected side effects (same
 * pattern as lib/purchase-email/engine.ts), so the exact production logic runs
 * in the offline certification tests. lib/certificates.ts wires the real deps.
 *
 * Invariants guarded here:
 *  - One certificate per (student_id, course_id) — the DB unique constraint is
 *    the backstop; a unique-violation race re-reads and returns the winner's
 *    row instead of failing or duplicating.
 *  - Certificate numbers are `PDG-` + 8 chars from cryptographic randomness,
 *    retried on a number collision. Existing numbers are never changed.
 *  - A repeat issuance for an existing certificate never re-emails unless the
 *    caller explicitly passes resendEmail (admin resend).
 */

export type CertDb = { from(table: string): any };

export type CertificateRow = {
  id: string;
  student_id: string;
  course_id: string | null;
  learning_path_id?: string | null;
  certificate_number: string;
  issued_at: string;
  completed_at: string | null;
  is_valid: boolean;
  template_key: string | null;
  recipient_name: string | null;
};

export type IssueCertificateDeps = {
  resolveCanonicalStudentId: (
    db: CertDb,
    params: { studentId: string; email: string },
  ) => Promise<string>;
  reconcileOrphanCertificates: (
    db: CertDb,
    params: { authUserId: string; email: string },
  ) => Promise<void>;
  resolveTemplateKey: (db: CertDb, courseId: string) => Promise<string | null>;
  notify: (params: {
    studentId: string;
    type: string;
    title: string;
    message: string;
    linkUrl: string;
  }) => Promise<void>;
  sendIssuedEmail: (params: {
    studentId: string;
    courseId: string;
    certificateId: string;
    certificateNumber: string;
    recipientName: string;
    email: string;
    courseTitle: string;
    issuedAt: string;
    completedAt?: string | null;
  }) => Promise<unknown>;
  /** Injectable for tests; defaults to generateCertificateNumber. */
  generateNumber?: () => string;
};

const NUMBER_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** Generate a unique, human-readable certificate number, e.g. PDG-7F3A9C2B. */
export function generateCertificateNumber(): string {
  const bytes = new Uint8Array(8);
  const out: string[] = [];
  while (out.length < 8) {
    globalThis.crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (out.length >= 8) break;
      // Rejection sampling: 252 is the largest multiple of 36 below 256.
      if (byte < 252) out.push(NUMBER_ALPHABET[byte % NUMBER_ALPHABET.length]);
    }
  }
  return `PDG-${out.join("")}`;
}

export function certificateRecipientName(params: {
  recipientName?: string | null;
  profileFullName?: string | null;
  email?: string | null;
}) {
  const fromCert = params.recipientName?.trim();
  if (fromCert) return fromCert;
  const fromProfile = params.profileFullName?.trim();
  if (fromProfile) return fromProfile;
  return params.email?.split("@")[0] ?? "Student";
}

function isUniqueViolation(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  return error.code === "23505" || /duplicate|unique/i.test(error.message ?? "");
}

function isNumberCollision(error: { code?: string; message?: string } | null | undefined) {
  if (!isUniqueViolation(error)) return false;
  return /certificate_number/i.test(error?.message ?? "");
}

export type IssueCertificateParams = {
  studentId: string;
  courseId: string;
  completedAt?: string;
  recipientName?: string;
  sendEmail?: boolean;
  /** When true, email even if the certificate already exists (admin resend). */
  resendEmail?: boolean;
};

async function handleExisting(
  db: CertDb,
  deps: IssueCertificateDeps,
  params: IssueCertificateParams,
  existing: CertificateRow,
  profile: { full_name: string | null; email: string },
  canonicalStudentId: string,
  courseTitle: string,
): Promise<CertificateRow> {
  const nameOnCert = certificateRecipientName({
    recipientName: existing.recipient_name ?? params.recipientName,
    profileFullName: profile.full_name,
    email: profile.email,
  });

  if (params.recipientName?.trim() && params.recipientName.trim() !== existing.recipient_name) {
    await db
      .from("certificates")
      .update({ recipient_name: params.recipientName.trim() })
      .eq("id", existing.id);
    existing = { ...existing, recipient_name: params.recipientName.trim() };
  } else if (!existing.recipient_name) {
    await db.from("certificates").update({ recipient_name: nameOnCert }).eq("id", existing.id);
    existing = { ...existing, recipient_name: nameOnCert };
  }

  // Idempotent: do not re-email on retries unless explicitly requested.
  if (params.sendEmail !== false && params.resendEmail) {
    await deps.sendIssuedEmail({
      studentId: canonicalStudentId,
      courseId: params.courseId,
      certificateId: existing.id,
      certificateNumber: existing.certificate_number,
      recipientName: params.recipientName?.trim() || nameOnCert,
      email: profile.email,
      courseTitle,
      issuedAt: existing.issued_at,
      completedAt: existing.completed_at,
    });
  }
  return existing;
}

/**
 * Issue a certificate for a student+course (idempotent). Sends email with PDF
 * attachment and in-app notification when sendEmail is true (default).
 */
export async function issueCertificateCore(
  db: CertDb,
  deps: IssueCertificateDeps,
  params: IssueCertificateParams,
): Promise<CertificateRow | null> {
  const { data: profile } = await db
    .from("profiles")
    .select("full_name, email")
    .eq("id", params.studentId)
    .maybeSingle();

  if (!profile?.email) return null;

  const canonicalStudentId = await deps.resolveCanonicalStudentId(db, {
    studentId: params.studentId,
    email: profile.email,
  });
  await deps.reconcileOrphanCertificates(db, {
    authUserId: canonicalStudentId,
    email: profile.email,
  });

  const recipientName = certificateRecipientName({
    recipientName: params.recipientName,
    profileFullName: profile.full_name,
    email: profile.email,
  });

  const { data: course } = await db
    .from("courses")
    .select("title")
    .eq("id", params.courseId)
    .maybeSingle();
  const courseTitle = course?.title ?? "your course";

  const { data: existing } = await db
    .from("certificates")
    .select("*")
    .eq("student_id", canonicalStudentId)
    .eq("course_id", params.courseId)
    .maybeSingle();

  if (existing) {
    return handleExisting(db, deps, params, existing as CertificateRow, profile, canonicalStudentId, courseTitle);
  }

  const templateKey = await deps.resolveTemplateKey(db, params.courseId);
  const generateNumber = deps.generateNumber ?? generateCertificateNumber;

  let cert: CertificateRow | null = null;
  for (let attempt = 0; attempt < 5 && !cert; attempt += 1) {
    const { data, error } = await db
      .from("certificates")
      .insert({
        student_id: canonicalStudentId,
        course_id: params.courseId,
        certificate_number: generateNumber(),
        completed_at: params.completedAt ?? new Date().toISOString(),
        is_valid: true,
        template_key: templateKey,
        recipient_name: recipientName,
      })
      .select("*")
      .single();
    if (!error && data) {
      cert = data as CertificateRow;
      break;
    }
    if (isNumberCollision(error)) continue; // fresh number, retry
    if (isUniqueViolation(error)) {
      // Lost a (student_id, course_id) race — the winner's row is the result.
      const { data: raced } = await db
        .from("certificates")
        .select("*")
        .eq("student_id", canonicalStudentId)
        .eq("course_id", params.courseId)
        .maybeSingle();
      if (raced) {
        return handleExisting(db, deps, params, raced as CertificateRow, profile, canonicalStudentId, courseTitle);
      }
      return null;
    }
    return null;
  }
  if (!cert) return null;

  await deps.notify({
    studentId: canonicalStudentId,
    type: "certificate_issued",
    title: "Certificate issued",
    message: `Your certificate for "${courseTitle}" is ready.`,
    linkUrl: `/certificates/${cert.id}`,
  });

  if (params.sendEmail !== false) {
    await deps.sendIssuedEmail({
      studentId: canonicalStudentId,
      courseId: params.courseId,
      certificateId: cert.id,
      certificateNumber: cert.certificate_number,
      recipientName,
      email: profile.email,
      courseTitle,
      issuedAt: cert.issued_at,
      completedAt: cert.completed_at,
    });
  }

  return cert;
}
