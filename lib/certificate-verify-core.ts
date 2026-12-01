/**
 * Public certificate verification lookup — PLAIN sequential queries only (no
 * embedded PostgREST joins), one source of truth: the same `certificates` row
 * backs the student view, the PDF and this verification record.
 *
 * Framework-free (injected db client) so the offline certification suite can
 * assert the verification data matches the underlying record exactly,
 * including the revoked state.
 */

export type CertDb = { from(table: string): any };

export type VerifiedCertificate = {
  id: string;
  studentId: string;
  certificateNumber: string;
  issuedAt: string;
  completedAt: string | null;
  /** false = revoked/invalid; the record exists but must not display as valid. */
  isValid: boolean;
  recipientName: string;
  subjectTitle: string;
  kind: "course" | "learning_path";
  learningPathSlug: string | null;
  creatorName: string | null;
};

type CertRow = {
  id: string;
  student_id: string;
  course_id: string | null;
  learning_path_id?: string | null;
  certificate_number: string;
  issued_at: string;
  completed_at: string | null;
  is_valid: boolean;
  recipient_name: string | null;
};

const CERT_SELECT_WITH_PATH =
  "id, student_id, course_id, learning_path_id, certificate_number, issued_at, completed_at, is_valid, recipient_name";
const CERT_SELECT_BASE =
  "id, student_id, course_id, certificate_number, issued_at, completed_at, is_valid, recipient_name";

async function selectCert(db: CertDb, column: "certificate_number" | "id", value: string) {
  let query = await db.from("certificates").select(CERT_SELECT_WITH_PATH).eq(column, value).maybeSingle();
  if (query.error && /learning_path_id|does not exist|could not find/i.test(query.error.message)) {
    query = await db.from("certificates").select(CERT_SELECT_BASE).eq(column, value).maybeSingle();
  }
  if (query.error) throw new Error(query.error.message);
  return (query.data as CertRow | null) ?? null;
}

async function normaliseCert(db: CertDb, cert: CertRow): Promise<VerifiedCertificate> {

  const { data: profile } = await db
    .from("profiles")
    .select("full_name")
    .eq("id", cert.student_id)
    .maybeSingle();

  let subjectTitle: string | null = null;
  let learningPathSlug: string | null = null;
  let creatorName: string | null = null;
  const kind: "course" | "learning_path" = cert.learning_path_id ? "learning_path" : "course";

  if (cert.course_id) {
    const { data: course } = await db
      .from("courses")
      .select("title")
      .eq("id", cert.course_id)
      .maybeSingle();
    subjectTitle = course?.title ?? null;
  }
  if (cert.learning_path_id) {
    const { data: path } = await db
      .from("learning_paths")
      .select("title, slug, creator_profile_id")
      .eq("id", cert.learning_path_id)
      .maybeSingle();
    subjectTitle = subjectTitle ?? path?.title ?? null;
    learningPathSlug = path?.slug ?? null;
    if (path?.creator_profile_id) {
      const { data: creator } = await db
        .from("creator_profiles")
        .select("display_name")
        .eq("id", path.creator_profile_id)
        .maybeSingle();
      creatorName = creator?.display_name ?? null;
    }
  }

  return {
    id: cert.id,
    studentId: cert.student_id,
    certificateNumber: cert.certificate_number,
    issuedAt: cert.issued_at,
    completedAt: cert.completed_at,
    isValid: cert.is_valid,
    recipientName: cert.recipient_name?.trim() || profile?.full_name?.trim() || "—",
    subjectTitle: subjectTitle || "—",
    kind,
    learningPathSlug,
    creatorName,
  };
}

export async function loadCertificateByNumber(
  db: CertDb,
  certificateNumber: string,
): Promise<VerifiedCertificate | null> {
  const number = certificateNumber.trim();
  if (!number) return null;
  const cert = await selectCert(db, "certificate_number", number);
  if (!cert) return null;
  return normaliseCert(db, cert);
}

/** Same normalised record, loaded by row id (PDF route, admin actions). */
export async function loadCertificateById(
  db: CertDb,
  certificateId: string,
): Promise<VerifiedCertificate | null> {
  const cert = await selectCert(db, "id", certificateId);
  if (!cert) return null;
  return normaliseCert(db, cert);
}
