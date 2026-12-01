#!/usr/bin/env node
/**
 * Certificate system repair — offline regression suite.
 *
 * Guards the 2026-12-01 incident: a student (fixture mirror of Tawa's case)
 * held a valid certificate that verified publicly, yet the owner view
 * returned "Page not found". Runs the REAL production cores against an
 * in-memory query fake with the production uniqueness rules:
 *   lib/student-certificates-core.ts  (plain-query owner loaders)
 *   lib/certificate-verify-core.ts    (public verification lookup)
 *   lib/certificates-core.ts          (idempotent issuance)
 *   lib/certificate-reconcile.ts      (student-wide reconciliation)
 *   lib/certificate-pdf.ts            (A4 landscape PDF + QR)
 *   lib/purchase-email/engine.ts      (certificate email delivery tracking)
 * No live sends, no real students.
 *
 * Run: npm run test:certificate-system
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ts = (rel) => pathToFileURL(join(root, rel)).href;
const src = (rel) => readFileSync(join(root, rel), "utf8");

const studentCerts = await import(ts("lib/student-certificates-core.ts"));
const verifyCore = await import(ts("lib/certificate-verify-core.ts"));
const certCore = await import(ts("lib/certificates-core.ts"));
const reconcile = await import(ts("lib/certificate-reconcile.ts"));
const design = await import(ts("lib/certificate-design.ts"));
const pdfLib = await import(ts("lib/certificate-pdf.ts"));
const templates = await import(ts("lib/email/system-templates.ts"));
const engine = await import(ts("lib/purchase-email/engine.ts"));
const { PDFDocument, PDFName, PDFDict, PDFRawStream } = await import("pdf-lib");

const COURSE = "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb"; // Masterclass fixture id
const COURSE_TITLE = "AI Ads Automation Masterclass";
const STUDENT = "aaaaaaaa-1111-2222-3333-444444444444";
const OTHER = "bbbbbbbb-1111-2222-3333-444444444444";
const CERT_ID = "25eb2314-4a79-43ff-9bdf-362a81b58331";
const CERT_NUMBER = "PDG-42256NAJ";
const ISSUED = "2026-11-20T10:00:00.000Z";
const COMPLETED = "2026-11-19T15:30:00.000Z";
const BASE = "https://www.digitalskillx.com";
const VERIFY_URL = `${BASE}/verify/${CERT_NUMBER}`;

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`PASS: ${label}`);
}

/* ------------------------------------------------------------------------ */
/* In-memory Supabase fake (same shape as test-purchase-email-monitoring)    */
/* ------------------------------------------------------------------------ */
const UNIQUE = {
  certificates: [
    { key: (r) => (r.course_id ? `sc:${r.student_id}:${r.course_id}` : null), constraint: "certificates_student_course_uidx" },
    { key: (r) => `num:${r.certificate_number}`, constraint: "certificates_certificate_number_key" },
  ],
  purchase_email_deliveries: [
    { key: (r) => `ref_type:${r.transaction_reference}:${r.email_type}`, constraint: "purchase_email_deliveries_reference_type_key" },
    { key: (r) => (r.provider_message_id ? `mid:${r.provider_message_id}` : null), constraint: "purchase_email_deliveries_message_id_key" },
  ],
  purchase_email_attempts: [
    { key: (r) => `att:${r.delivery_id}:${r.attempt_no}`, constraint: "purchase_email_attempts_delivery_attempt_key" },
  ],
};
const DEFAULTS = {
  certificates: { is_valid: true, template_key: null, recipient_name: null, completed_at: null, learning_path_id: null },
  purchase_email_deliveries: {
    status: "pending", provider_message_id: null, attempt_count: 0, last_error: null,
    last_attempt_at: null, next_retry_at: null, delivered_at: null,
    flagged_for_intervention: false, course_id: null, student_id: null,
  },
};

function createDb(clock) {
  const tables = {};
  let seq = 0;
  const t = (name) => (tables[name] ??= []);
  function violates(table, row, ignore) {
    for (const rule of UNIQUE[table] ?? []) {
      const k = rule.key(row);
      if (!k) continue;
      if (t(table).some((r) => r !== ignore && rule.key(r) === k)) return rule.constraint;
    }
    return null;
  }
  function builder(table) {
    const st = { op: "select", filters: [], payload: null, want: false, order: null, orderAsc: true, max: null };
    const match = (row) =>
      st.filters.every(({ type, col, val }) => {
        const v = row[col] ?? null;
        if (type === "eq") return v === val;
        if (type === "is") return v === val;
        if (type === "not_is") return v !== val;
        if (type === "in") return val.includes(v);
        return true;
      });
    async function exec() {
      await new Promise((r) => setImmediate(r));
      const rows = t(table);
      if (st.op === "insert") {
        const row = { ...(DEFAULTS[table] ?? {}), ...st.payload };
        row.id ??= `${table.slice(0, 4)}_${++seq}`;
        row.created_at ??= new Date(clock.now).toISOString();
        row.updated_at ??= row.created_at;
        if (table === "certificates" && !row.issued_at) row.issued_at = row.created_at;
        const bad = violates(table, row);
        if (bad) {
          return { data: null, error: { code: "23505", message: `duplicate key value violates unique constraint "${bad}"` } };
        }
        rows.push(row);
        return { data: st.want ? [{ ...row }] : null, error: null };
      }
      if (st.op === "update") {
        const hit = rows.filter(match);
        for (const row of hit) {
          const bad = violates(table, { ...row, ...st.payload }, row);
          if (bad) return { data: null, error: { code: "23505", message: `duplicate key value violates unique constraint "${bad}"` } };
          Object.assign(row, st.payload);
        }
        return { data: st.want ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      let hit = rows.filter(match).map((r) => ({ ...r }));
      if (st.order) {
        hit.sort((a, b) => String(a[st.order] ?? "").localeCompare(String(b[st.order] ?? "")));
        if (!st.orderAsc) hit.reverse();
      }
      if (st.max != null) hit = hit.slice(0, st.max);
      return { data: hit, error: null };
    }
    const api = {
      insert(p) { st.op = "insert"; st.payload = p; return api; },
      update(p) { st.op = "update"; st.payload = p; return api; },
      select() { st.want = true; return api; },
      eq(col, val) { st.filters.push({ type: "eq", col, val }); return api; },
      is(col, val) { st.filters.push({ type: "is", col, val }); return api; },
      not(col, op, val) { st.filters.push({ type: "not_is", col, val }); return api; },
      in(col, val) { st.filters.push({ type: "in", col, val }); return api; },
      order(col, opts) { st.order = col; st.orderAsc = opts?.ascending !== false; return api; },
      limit(n) { st.max = n; return api; },
      async maybeSingle() {
        const r = await exec();
        return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error };
      },
      async single() {
        const r = await exec();
        if (r.error) return { data: null, error: r.error };
        const row = Array.isArray(r.data) ? r.data[0] ?? null : r.data;
        return row ? { data: row, error: null } : { data: null, error: { message: "not found" } };
      },
      then(res, rej) { return exec().then(res, rej); },
    };
    return api;
  }
  return { from: builder, tables, t };
}

function newClock() {
  return { now: Date.parse("2026-12-01T10:00:00Z") };
}

async function seedOwnerFixture(db) {
  await db.from("profiles").insert({ id: STUDENT, email: "tawa@example.com", full_name: "Tawa Anike Bashiru" });
  await db.from("profiles").insert({ id: OTHER, email: "other@example.com", full_name: "Other Student" });
  await db.from("courses").insert({ id: COURSE, title: COURSE_TITLE, certificate_enabled: true });
  await db.from("certificates").insert({
    id: CERT_ID,
    student_id: STUDENT,
    course_id: COURSE,
    certificate_number: CERT_NUMBER,
    issued_at: ISSUED,
    completed_at: COMPLETED,
    is_valid: true,
    template_key: "gold_charcoal",
    recipient_name: "Tawa Anike Bashiru",
  });
}

/* ------------------------------------------------------------------------ */
/* 1. Owner regression: the email-button URL resolves for the OWNER          */
/* ------------------------------------------------------------------------ */
{
  const db = createDb(newClock());
  await seedOwnerFixture(db);
  const detail = await studentCerts.loadStudentCertificateById(db, {
    studentId: STUDENT,
    certificateId: CERT_ID,
    profileFullName: "Tawa Anike Bashiru",
    profileEmail: "tawa@example.com",
  });
  assert.ok(detail, "owner must be able to load their own certificate (the 404 regression)");
  assert.equal(detail.certificateNumber, CERT_NUMBER);
  assert.equal(detail.courseTitle, COURSE_TITLE);
  assert.equal(detail.recipientName, "Tawa Anike Bashiru");
  assert.equal(detail.isValid, true);

  const nonOwner = await studentCerts.loadStudentCertificateById(db, {
    studentId: OTHER,
    certificateId: CERT_ID,
  });
  assert.equal(nonOwner, null, "a genuine non-owner gets null (404)");

  const missing = await studentCerts.loadStudentCertificateById(db, {
    studentId: STUDENT,
    certificateId: "00000000-0000-0000-0000-000000000000",
  });
  assert.equal(missing, null);
  ok("1. email button URL resolves for the owner; 404 only for non-owner / missing");
}

/* ------------------------------------------------------------------------ */
/* 2. Verification data matches the record                                   */
/* ------------------------------------------------------------------------ */
{
  const db = createDb(newClock());
  await seedOwnerFixture(db);
  const v = await verifyCore.loadCertificateByNumber(db, CERT_NUMBER);
  assert.ok(v);
  assert.equal(v.id, CERT_ID);
  assert.equal(v.certificateNumber, CERT_NUMBER);
  assert.equal(v.recipientName, "Tawa Anike Bashiru");
  assert.equal(v.subjectTitle, COURSE_TITLE);
  assert.equal(v.issuedAt, ISSUED);
  assert.equal(v.completedAt, COMPLETED);
  assert.equal(v.isValid, true);
  assert.equal(await verifyCore.loadCertificateByNumber(db, "PDG-UNKNOWN0"), null);
  ok("2. verification lookup returns exactly the certificate record");
}

/* ------------------------------------------------------------------------ */
/* 3+4. PDF: genuine A4 landscape, full record content, QR encodes the URL   */
/* ------------------------------------------------------------------------ */
{
  const input = {
    recipientName: "Tawa Anike Bashiru",
    courseTitle: COURSE_TITLE,
    certificateNumber: CERT_NUMBER,
    issuedAt: ISSUED,
    completedAt: COMPLETED,
    verifyUrl: VERIFY_URL,
  };
  const plan = pdfLib.certificatePdfPlan(input);
  assert.equal(plan.pageWidth, 842);
  assert.equal(plan.pageHeight, 595);
  const texts = plan.texts.map((t) => t.text);
  assert.ok(texts.includes("Tawa Anike Bashiru"), "learner name in PDF");
  assert.ok(texts.includes(COURSE_TITLE), "course title in PDF");
  assert.ok(texts.some((t) => t.includes(`Certificate No. ${CERT_NUMBER}`)), "number in PDF");
  assert.ok(texts.some((t) => t.startsWith("Completed: ")), "completion date in PDF");
  assert.ok(texts.some((t) => t.startsWith("Issued: ")), "issue date in PDF");
  assert.ok(texts.includes("Pdigital MarketStore Ltd"), "issuer legal name (lib/org.ts) in PDF");
  assert.ok(texts.includes(VERIFY_URL), "verify URL printed in PDF");
  assert.ok(!texts.some((t) => /hours|duration|grade|accredit/i.test(t)), "no forbidden content");
  const nameRun = plan.texts.find((t) => t.text === "Tawa Anike Bashiru");
  const courseRun = plan.texts.find((t) => t.text === COURSE_TITLE);
  assert.ok(nameRun.size > courseRun.size, "learner name is the most prominent element");
  assert.equal(plan.qrVerifyUrl, VERIFY_URL, "QR encodes exactly the public verify URL");

  const buf = await pdfLib.generateCertificatePdfBuffer(input);
  assert.equal(buf.slice(0, 4).toString(), "%PDF");
  const doc = await PDFDocument.load(buf);
  const pages = doc.getPages();
  assert.equal(pages.length, 1);
  const size = pages[0].getSize();
  assert.equal(size.width, 842);
  assert.equal(size.height, 595);
  const resources = pages[0].node.Resources();
  const xobjects = resources?.lookup(PDFName.of("XObject"), PDFDict);
  let imageWidths = [];
  if (xobjects) {
    for (const [, ref] of xobjects.entries()) {
      const obj = doc.context.lookup(ref);
      const dict = obj instanceof PDFRawStream ? obj.dict : obj;
      if (dict?.get?.(PDFName.of("Subtype"))?.toString() === "/Image") {
        imageWidths.push(dict.get(PDFName.of("Width"))?.asNumber());
      }
    }
  }
  assert.ok(imageWidths.includes(240), "the embedded image is the 240px QR PNG");
  const qrPng = await pdfLib.certificateQrPngBuffer(VERIFY_URL);
  assert.equal(qrPng.slice(1, 4).toString(), "PNG");
  assert.equal(
    design.certificatePdfFilename(COURSE_TITLE),
    "DigitalSkillX-Certificate-ai-ads-automation-masterclass.pdf",
  );
  ok("3+4. PDF is a real A4-landscape document with the full record and a QR for the exact verify URL");
}

/* ------------------------------------------------------------------------ */
/* 5. List + pending data for the student dashboard                          */
/* ------------------------------------------------------------------------ */
{
  const db = createDb(newClock());
  await seedOwnerFixture(db);
  const COURSE2 = "course-2";
  await db.from("courses").insert({ id: COURSE2, title: "Second Course", certificate_enabled: true });
  await db.from("enrollments").insert({ student_id: STUDENT, course_id: COURSE2, completed_at: COMPLETED });
  const list = await studentCerts.loadStudentCertificates(db, { studentId: STUDENT });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, CERT_ID);
  assert.equal(list[0].certificateNumber, CERT_NUMBER);
  assert.equal(list[0].isValid, true);
  const pending = await studentCerts.loadPendingCertificates(db, { studentId: STUDENT });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].courseId, COURSE2);
  ok("5. list shows the certificate with working identifiers; completed-without-record shows as pending");
}

/* ------------------------------------------------------------------------ */
/* Issuance deps wired to the REAL issuance core                             */
/* ------------------------------------------------------------------------ */
function issueDeps(calls, overrides = {}) {
  return {
    resolveCanonicalStudentId: async (_db, { studentId }) => studentId,
    reconcileOrphanCertificates: async () => {},
    resolveTemplateKey: async () => "gold_charcoal",
    notify: async () => {},
    sendIssuedEmail: async (p) => { calls.emails.push(p); },
    ...overrides,
  };
}

async function seedEligible(db, { studentId = STUDENT, courseId = COURSE, completedAt = COMPLETED } = {}) {
  await db.from("enrollments").insert({ student_id: studentId, course_id: courseId, completed_at: completedAt });
}

function reconcileDeps(db, calls) {
  return {
    issueCertificate: async (params) =>
      certCore.issueCertificateCore(db, issueDeps(calls), { ...params, sendEmail: false }),
    sendNotification: async (cert) => {
      calls.notifications.push(cert);
      // Simulate the tracked send: it creates the monitor record.
      await db.from("purchase_email_deliveries").insert({
        transaction_reference: `cert:${cert.id}`,
        email_type: "course_completion_certificate",
        recipient: "student@example.com",
        status: "accepted",
        attempt_count: 1,
      });
      return { sent: true };
    },
    sleep: async () => {},
  };
}

/* ------------------------------------------------------------------------ */
/* 6. Eligible student without a record -> reconcile creates exactly one     */
/* ------------------------------------------------------------------------ */
{
  const db = createDb(newClock());
  await db.from("profiles").insert({ id: STUDENT, email: "ada@example.com", full_name: "Ada Eligible" });
  await db.from("courses").insert({ id: COURSE, title: COURSE_TITLE, certificate_enabled: true });
  await seedEligible(db);
  const calls = { emails: [], notifications: [] };
  const deps = reconcileDeps(db, calls);
  const r1 = await reconcile.runCertificateReconcile(db, deps, { apply: true });
  assert.equal(r1.created, 1);
  assert.equal(db.t("certificates").length, 1);
  assert.equal(calls.notifications.length, 1, "the new certificate gets its one tracked notification");
  const r2 = await reconcile.runCertificateReconcile(db, deps, { apply: true });
  assert.equal(r2.created, 0);
  assert.equal(r2.alreadyValid, 1);
  assert.equal(db.t("certificates").length, 1, "rerun creates no duplicate");
  assert.equal(calls.notifications.length, 1, "rerun sends no second notification");
  ok("6. reconcile issues exactly one certificate + one notification to an eligible student");
}

/* ------------------------------------------------------------------------ */
/* 7. Existing valid certificate -> preserved, nothing created               */
/* ------------------------------------------------------------------------ */
{
  const db = createDb(newClock());
  await seedOwnerFixture(db);
  await seedEligible(db);
  await db.from("purchase_email_deliveries").insert({
    transaction_reference: `cert:${CERT_ID}`,
    email_type: "course_completion_certificate",
    recipient: "tawa@example.com",
    status: "delivered",
    attempt_count: 1,
  });
  const calls = { emails: [], notifications: [] };
  const r = await reconcile.runCertificateReconcile(db, reconcileDeps(db, calls), { apply: true });
  assert.equal(r.created, 0);
  assert.equal(r.alreadyValid, 1);
  assert.equal(r.delivered, 1);
  assert.equal(calls.notifications.length, 0, "delivered email is never resent");
  assert.equal(db.t("certificates").length, 1);
  assert.equal(db.t("certificates")[0].certificate_number, CERT_NUMBER, "existing number preserved");
  ok("7. existing valid certificate preserved; delivered email not resent");
}

/* ------------------------------------------------------------------------ */
/* 8. Duplicate completion event -> no duplicate cert, no duplicate email    */
/* ------------------------------------------------------------------------ */
{
  const db = createDb(newClock());
  await db.from("profiles").insert({ id: STUDENT, email: "ada@example.com", full_name: "Ada Eligible" });
  await db.from("courses").insert({ id: COURSE, title: COURSE_TITLE, certificate_enabled: true });
  const calls = { emails: [], notifications: [] };
  const deps = issueDeps(calls);
  const first = await certCore.issueCertificateCore(db, deps, { studentId: STUDENT, courseId: COURSE, completedAt: COMPLETED });
  const second = await certCore.issueCertificateCore(db, deps, { studentId: STUDENT, courseId: COURSE, completedAt: COMPLETED });
  assert.ok(first && second);
  assert.equal(first.id, second.id);
  assert.equal(db.t("certificates").length, 1);
  assert.equal(calls.emails.length, 1, "duplicate completion event sends no second email");

  // Number collision: first generated number is taken by another certificate.
  const db2 = createDb(newClock());
  await db2.from("profiles").insert({ id: STUDENT, email: "ada@example.com", full_name: "Ada" });
  await db2.from("profiles").insert({ id: OTHER, email: "oth@example.com", full_name: "Oth" });
  await db2.from("courses").insert({ id: COURSE, title: COURSE_TITLE, certificate_enabled: true });
  await db2.from("certificates").insert({
    id: "cert-other", student_id: OTHER, course_id: "course-x",
    certificate_number: "PDG-TAKEN001", issued_at: ISSUED, is_valid: true, recipient_name: "Oth",
  });
  const numbers = ["PDG-TAKEN001", "PDG-FRESH002"];
  const deps2 = issueDeps({ emails: [] }, { generateNumber: () => numbers.shift() ?? "PDG-FRESH002" });
  const cert = await certCore.issueCertificateCore(db2, deps2, { studentId: STUDENT, courseId: COURSE });
  assert.ok(cert);
  assert.equal(cert.certificate_number, "PDG-FRESH002", "number collision retries with a fresh number");
  assert.match(certCore.generateCertificateNumber(), /^PDG-[0-9A-Z]{8}$/);
  ok("8. duplicate completion is idempotent; number collisions retry; PDG- format preserved");
}

/* ------------------------------------------------------------------------ */
/* 9. Ineligible student -> no certificate                                   */
/* ------------------------------------------------------------------------ */
{
  const db = createDb(newClock());
  await db.from("profiles").insert({ id: STUDENT, email: "ada@example.com", full_name: "Ada" });
  await db.from("courses").insert({ id: COURSE, title: COURSE_TITLE, certificate_enabled: true });
  // Enrolled but NOT completed (completed_at null) — not eligible.
  await db.from("enrollments").insert({ student_id: STUDENT, course_id: COURSE, completed_at: null });
  const calls = { emails: [], notifications: [] };
  const r = await reconcile.runCertificateReconcile(db, reconcileDeps(db, calls), { apply: true });
  assert.equal(r.eligible, 0);
  assert.equal(r.created, 0);
  assert.equal(db.t("certificates").length, 0);
  ok("9. ineligible student (not completed) receives no certificate");
}

/* ------------------------------------------------------------------------ */
/* 10. Corrected email: both canonical links, no legacy URL                  */
/* ------------------------------------------------------------------------ */
{
  const tpl = templates.courseCompletionCertificateEmail({
    firstName: "Tawa",
    courseTitle: COURSE_TITLE,
    certificateNumber: CERT_NUMBER,
    certificateUrl: `${BASE}/certificates/${CERT_ID}`,
    verifyUrl: VERIFY_URL,
    supportEmail: "courses@digitalskillx.com",
  });
  assert.ok(tpl.html.includes(`href="${BASE}/certificates/${CERT_ID}"`), "view/download link present");
  assert.ok(
    tpl.html.replace(/&amp;/g, "&").includes("View & download certificate"),
    "view/download label present",
  );
  assert.ok(tpl.html.includes(`href="${VERIFY_URL}"`), "verify link present");
  assert.ok(tpl.html.includes("Verify your certificate"), "verify label present");
  const certUrls = tpl.html.match(/\/certificates\/[0-9a-f-]+/g) ?? [];
  assert.deepEqual(certUrls, [`/certificates/${CERT_ID}`], "only the canonical certificate URL appears");

  const triggers = src("lib/system-email-triggers.ts");
  assert.ok(triggers.includes("cert:${params.certificateId}"), "issuance email is monitor-keyed cert:<id>");
  assert.ok(triggers.includes("/certificates/${params.certificateId}"), "canonical view URL construction");
  assert.ok(triggers.includes("/verify/${params.certificateNumber}"), "canonical verify URL construction");
  const emailDir = src("lib/email/templates.ts");
  assert.ok(!/digitalskillx\.com\/(certificates|verify)\//.test(emailDir), "no hardcoded legacy URL in templates");
  ok("10. certificate email carries both working canonical links and no legacy URL pattern");
}

/* ------------------------------------------------------------------------ */
/* 11. Revoked certificate: verify shows revoked, PDF refused, view flagged  */
/* ------------------------------------------------------------------------ */
{
  const db = createDb(newClock());
  await seedOwnerFixture(db);
  await db.from("certificates").update({ is_valid: false }).eq("id", CERT_ID);
  const v = await verifyCore.loadCertificateByNumber(db, CERT_NUMBER);
  assert.ok(v);
  assert.equal(v.isValid, false, "verify data exposes the revoked status");
  assert.equal(design.certificateDownloadAllowed({ isValid: v.isValid }), false, "PDF download refused for revoked");
  assert.equal(design.certificateDownloadAllowed({ isValid: true }), true);
  const detail = await studentCerts.loadStudentCertificateById(db, { studentId: STUDENT, certificateId: CERT_ID });
  assert.ok(detail);
  assert.equal(detail.isValid, false, "owner view carries the revoked status for the banner");

  // Reconcile never re-issues over a revocation.
  await seedEligible(db);
  const calls = { emails: [], notifications: [] };
  const r = await reconcile.runCertificateReconcile(db, reconcileDeps(db, calls), { apply: true });
  assert.equal(r.created, 0);
  assert.equal(r.unresolved.length, 1);
  assert.equal(r.unresolved[0].reason, "certificate_revoked");
  assert.equal(db.t("certificates").length, 1);
  ok("11. revoked certificate: verify + view show revoked, PDF refused, reconcile does not re-issue");
}

/* ------------------------------------------------------------------------ */
/* 12. Print stylesheet + responsive markers                                 */
/* ------------------------------------------------------------------------ */
{
  const css = src("app/globals.css");
  assert.ok(css.includes("@page certificate-landscape"), "named print page present");
  assert.ok(css.includes("size: A4 landscape"), "A4 landscape print size");
  assert.ok(css.includes(".cert-print-page"), "print chrome-hiding scope present");
  const doc = src("components/certificates/certificate-document.tsx");
  assert.ok(doc.includes("clamp("), "responsive type scaling present");
  assert.ok(doc.includes('aspectRatio: "1.414 / 1"'), "A4 ratio on screen");
  const page = src("app/(student)/certificates/[id]/page.tsx");
  assert.ok(page.includes("/api/certificates/${cert.id}/pdf"), "download PDF action wired");
  assert.ok(page.includes("CopyVerifyLinkButton"), "copy verification link wired");
  assert.ok(page.includes("cert-print-page"), "page uses the print scope");
  ok("12. print stylesheet (A4 landscape, chrome hidden) and responsive certificate markers present");
}

/* ------------------------------------------------------------------------ */
/* Monitor wiring: certificate emails tracked under cert:<id>                */
/* ------------------------------------------------------------------------ */
{
  const db = createDb(newClock());
  const sends = [];
  const deps = {
    now: () => Date.parse("2026-12-01T10:00:00Z"),
    sendEmail: async (p) => { sends.push(p); return { messageId: "re_cert_1" }; },
    renderAccessEmail: async () => null,
    renderReceiptEmail: async () => null,
    verifyPaystack: async () => null,
    repairEnrolment: async () => ({ ok: false }),
    refulfilHeld: async () => ({ ok: false }),
    getResendEmailStatus: async () => null,
    sleep: async () => {},
    audit: async () => {},
  };
  const r1 = await engine.sendPurchaseEmailTracked(db, deps, {
    transactionReference: `cert:${CERT_ID}`,
    emailType: "course_completion_certificate",
    recipient: "tawa@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: { to: "tawa@example.com", subject: "Certificate ready", html: "<p>cert</p>", attachments: [{ filename: "cert.pdf", content: Buffer.from("%PDF") }] },
  });
  assert.equal(r1.sent, true);
  assert.equal(sends[0].attachments?.length, 1, "PDF attachment flows through the tracked send");
  const rows = db.t("purchase_email_deliveries");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].transaction_reference, `cert:${CERT_ID}`);
  assert.equal(rows[0].email_type, "course_completion_certificate");
  assert.equal(rows[0].status, "accepted");
  await engine.applyResendDeliveryEvent(db, deps, {
    type: "email.delivered",
    created_at: new Date().toISOString(),
    data: { email_id: "re_cert_1" },
  });
  assert.equal(rows[0].status, "delivered");
  const r2 = await engine.sendPurchaseEmailTracked(db, deps, {
    transactionReference: `cert:${CERT_ID}`,
    emailType: "course_completion_certificate",
    recipient: "tawa@example.com",
    preRendered: { to: "tawa@example.com", subject: "Certificate ready", html: "<p>cert</p>" },
  });
  assert.equal(r2.reason, "already_delivered");
  assert.equal(sends.length, 1, "no duplicate send after confirmed delivery");
  const r3 = await engine.sendPurchaseEmailTracked(db, deps, {
    transactionReference: `cert:another`,
    emailType: "course_completion_certificate",
    recipient: "x@example.com",
  });
  assert.equal(r3.reason, "render_failed", "certificate sends must be pre-rendered (they carry the PDF)");
  ok("monitor: certificate emails tracked under cert:<id>, delivered once, never duplicated");
}

console.log(`\nAll ${passed} certificate-system checks passed.`);
