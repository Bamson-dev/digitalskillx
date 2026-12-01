/**
 * Student certificate loaders — PLAIN sequential queries only.
 *
 * The previous implementation selected certificates with embedded PostgREST
 * joins (`course:courses(title), learning_path:learning_paths(title)`) through
 * the data layer, behind layered identity asserts. That path returned null
 * (→ 404 "Page not found") for a certificate whose owner verifiably existed —
 * Tawa's PDG-42256NAJ verified publicly while she got a 404 on the view page.
 *
 * This core is framework-free (injected db client, same pattern as
 * lib/purchase-email/engine.ts) so the offline certification suite runs the
 * exact production queries against fixtures — including the regression test
 * that the owning student can load their own certificate.
 *
 * Ownership rule: a certificate loads only when its stored student_id equals
 * the identity-resolved student id passed in by the server wrapper (which
 * first runs the canonical identity sync + orphan-certificate reconciliation).
 * A mismatch returns null — the page 404s — and that is correct ONLY for a
 * genuine non-owner.
 */

export type CertDb = { from(table: string): any };

export type StudentCertificateRow = {
  id: string;
  certificateNumber: string;
  issuedAt: string;
  isValid: boolean;
  courseId: string | null;
  courseTitle: string | null;
  recipientName: string;
};

export type StudentCertificateDetail = {
  id: string;
  certificateNumber: string;
  issuedAt: string;
  completedAt: string | null;
  isValid: boolean;
  templateKey: string | null;
  recipientName: string;
  courseId: string | null;
  courseTitle: string;
  kind: "course" | "learning_path";
};

export type PendingCertificate = {
  courseId: string;
  courseTitle: string;
  completedAt: string;
};

type CertRecord = {
  id: string;
  certificate_number: string;
  issued_at: string;
  completed_at: string | null;
  is_valid: boolean;
  template_key: string | null;
  recipient_name: string | null;
  student_id: string;
  course_id: string | null;
  learning_path_id?: string | null;
};

export function displayNameFrom(
  recipientName: string | null | undefined,
  profileName: string | null | undefined,
  email: string | null | undefined,
) {
  const trimmed = recipientName?.trim();
  if (trimmed) return trimmed;
  const fromProfile = profileName?.trim();
  if (fromProfile) return fromProfile;
  return email?.split("@")[0] ?? "Student";
}

const CERT_COLUMNS_WITH_PATH =
  "id, certificate_number, issued_at, completed_at, is_valid, template_key, recipient_name, student_id, course_id, learning_path_id";
const CERT_COLUMNS_BASE =
  "id, certificate_number, issued_at, completed_at, is_valid, template_key, recipient_name, student_id, course_id";

function isMissingPathColumn(error: { message?: string } | null | undefined) {
  return Boolean(error && /learning_path_id|does not exist|could not find/i.test(error.message ?? ""));
}

/** Select certificate rows plainly; retry without learning_path_id only if the column is absent (schema drift guard). */
async function selectCertificates(
  db: CertDb,
  apply: (query: any) => any,
): Promise<CertRecord[]> {
  const withPath = await apply(db.from("certificates").select(CERT_COLUMNS_WITH_PATH));
  if (!withPath.error) return (withPath.data ?? []) as CertRecord[];
  if (!isMissingPathColumn(withPath.error)) throw new Error(withPath.error.message);
  const base = await apply(db.from("certificates").select(CERT_COLUMNS_BASE));
  if (base.error) throw new Error(base.error.message);
  return (base.data ?? []) as CertRecord[];
}

async function selectCertificateById(db: CertDb, certificateId: string): Promise<CertRecord | null> {
  const rows = await selectCertificates(db, (q) => q.eq("id", certificateId));
  return rows[0] ?? null;
}

async function titleFor(db: CertDb, table: "courses" | "learning_paths", id: string): Promise<string | null> {
  const { data } = await db.from(table).select("title").eq("id", id).maybeSingle();
  return (data?.title as string | undefined) ?? null;
}

async function titlesFor(
  db: CertDb,
  table: "courses" | "learning_paths",
  ids: string[],
): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { data } = await db.from(table).select("id, title").in("id", ids);
  return new Map<string, string>((data ?? []).map((row: any) => [row.id as string, row.title as string]));
}

/** Load certificates owned by the resolved student id (plain queries). */
export async function loadStudentCertificates(
  db: CertDb,
  params: {
    studentId: string;
    profileFullName?: string | null;
    profileEmail?: string | null;
  },
): Promise<StudentCertificateRow[]> {
  const certs = await selectCertificates(db, (q) =>
    q.eq("student_id", params.studentId).order("issued_at", { ascending: false }),
  );
  if (!certs.length) return [];

  const courseIds = [...new Set(certs.map((r) => r.course_id).filter((id): id is string => Boolean(id)))];
  const pathIds = [
    ...new Set(certs.map((r) => r.learning_path_id).filter((id): id is string => Boolean(id))),
  ];
  const [courseTitles, pathTitles] = await Promise.all([
    titlesFor(db, "courses", courseIds),
    titlesFor(db, "learning_paths", pathIds),
  ]);

  return certs.map((row) => ({
    id: row.id,
    certificateNumber: row.certificate_number,
    issuedAt: row.issued_at,
    isValid: row.is_valid,
    courseId: row.course_id,
    courseTitle:
      (row.course_id ? courseTitles.get(row.course_id) : null) ??
      (row.learning_path_id ? pathTitles.get(row.learning_path_id) : null) ??
      null,
    recipientName: displayNameFrom(row.recipient_name, params.profileFullName, params.profileEmail),
  }));
}

/**
 * Load one certificate for its owner. Returns null when the certificate does
 * not exist OR belongs to a different student (genuine non-owner → 404).
 */
export async function loadStudentCertificateById(
  db: CertDb,
  params: {
    studentId: string;
    certificateId: string;
    profileFullName?: string | null;
    profileEmail?: string | null;
  },
): Promise<StudentCertificateDetail | null> {
  const cert = await selectCertificateById(db, params.certificateId);
  if (!cert || cert.student_id !== params.studentId) return null;

  const kind: "course" | "learning_path" = cert.learning_path_id ? "learning_path" : "course";
  let courseTitle: string | null = null;
  if (cert.course_id) courseTitle = await titleFor(db, "courses", cert.course_id);
  if (!courseTitle && cert.learning_path_id) {
    courseTitle = await titleFor(db, "learning_paths", cert.learning_path_id);
  }

  return {
    id: cert.id,
    certificateNumber: cert.certificate_number,
    issuedAt: cert.issued_at,
    completedAt: cert.completed_at,
    isValid: cert.is_valid,
    templateKey: cert.template_key,
    recipientName: displayNameFrom(cert.recipient_name, params.profileFullName, params.profileEmail),
    courseId: cert.course_id,
    courseTitle: courseTitle || "Certificate",
    kind,
  };
}

/**
 * Courses the student has completed (system-judged: enrollments.completed_at
 * set under the course completion rule) on certificate-enabled courses where
 * no certificate record exists yet — the honest "pending" state for the
 * student dashboard/list. Never claims a certificate was issued.
 */
export async function loadPendingCertificates(
  db: CertDb,
  params: { studentId: string },
): Promise<PendingCertificate[]> {
  const { data: enrollments, error } = await db
    .from("enrollments")
    .select("course_id, completed_at")
    .eq("student_id", params.studentId)
    .not("completed_at", "is", null);
  if (error) throw new Error(error.message);
  const completed = (enrollments ?? []) as Array<{ course_id: string; completed_at: string }>;
  if (!completed.length) return [];

  const courseIds = [...new Set(completed.map((e) => e.course_id))];
  const [{ data: courses }, certs] = await Promise.all([
    db.from("courses").select("id, title, certificate_enabled").in("id", courseIds),
    selectCertificates(db, (q) => q.eq("student_id", params.studentId)),
  ]);
  const enabledTitles = new Map<string, string>(
    (courses ?? [])
      .filter((c: any) => c.certificate_enabled)
      .map((c: any) => [c.id as string, c.title as string]),
  );
  const certifiedCourseIds = new Set(certs.map((c) => c.course_id).filter(Boolean));

  return completed
    .filter((e) => enabledTitles.has(e.course_id) && !certifiedCourseIds.has(e.course_id))
    .map((e) => ({
      courseId: e.course_id,
      courseTitle: enabledTitles.get(e.course_id) ?? "Course",
      completedAt: e.completed_at,
    }));
}
