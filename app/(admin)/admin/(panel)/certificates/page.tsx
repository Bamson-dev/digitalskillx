import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { Card } from "@/components/ui/card";
import { formatDate } from "@/lib/utils";
import {
  certificateOverview,
  listAdminCertificates,
  listQualifiedWithoutCertificate,
} from "@/lib/certificates-admin";
import { RevokeCertificateButton } from "@/components/admin/revoke-certificate-button";
import {
  issueMissingCertificateAction,
  regenerateCertificateAction,
  resendCertificateEmailAction,
  revokeCertificateAction,
} from "./actions";

export const metadata: Metadata = { title: "Certificates" };
export const dynamic = "force-dynamic";

type SP = Record<string, string | undefined>;

const EMAIL_LABEL: Record<string, string> = {
  pending: "Pending",
  accepted: "Accepted (awaiting delivery confirmation)",
  delivered: "Delivered",
  delayed: "Delayed",
  bounced: "Bounced",
  suppressed: "Suppressed",
  failed: "Failed",
};

export default async function AdminCertificatesPage({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const [overview, certificates, qualified] = await Promise.all([
    certificateOverview(),
    listAdminCertificates(),
    listQualifiedWithoutCertificate(),
  ]);

  const cards: Array<[string, string]> = [
    ["Enrolled (certificate courses)", String(overview.enrolled)],
    ["Eligible (completed)", String(overview.eligible)],
    ["Certificates issued", String(overview.issued)],
    ["Pending (eligible, no certificate)", String(overview.pending)],
    ["Valid", String(overview.valid)],
    ["Revoked / invalid", String(overview.revoked)],
    ["Emailed (tracked)", String(overview.emailed)],
    ["Email delivered", String(overview.delivered)],
    ["Email bounced", String(overview.bounced)],
    ["Email suppressed", String(overview.suppressed)],
    ["Email failed", String(overview.failed)],
    ["Flagged for intervention", String(overview.flagged)],
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Certificates</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Every course certificate, its delivery status, and students who qualified but have no
          certificate yet. Eligibility is the system&apos;s own completion judgement (lessons at the
          course&apos;s required percentage plus all quizzes passed, on a certificate-enabled
          course). Email status comes from the delivery monitor — a certificate email counts as
          delivered only when Resend confirms it.
        </p>
      </div>

      {searchParams.msg ? (
        <p className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{searchParams.msg}</p>
      ) : null}
      {searchParams.err ? (
        <p className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">{searchParams.err}</p>
      ) : null}
      {overview.pending > 0 ? (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {overview.pending} qualified student(s) have no certificate. Issue them below, or run the
          certificate reconciliation to repair everyone at once.
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {cards.map(([label, value]) => (
          <Card key={label}>
            <p className="text-xs uppercase tracking-wide text-muted">{label}</p>
            <p className="text-2xl font-bold">{value}</p>
          </Card>
        ))}
      </div>

      <h2 className="text-lg font-bold">Qualified but no certificate</h2>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead>
            <tr className="border-b bg-gray-50 text-xs uppercase tracking-wide text-muted">
              <th className="px-3 py-2">Student</th>
              <th className="px-3 py-2">Course</th>
              <th className="px-3 py-2">Completed</th>
              <th className="px-3 py-2">Action</th>
            </tr>
          </thead>
          <tbody>
            {qualified.map((q) => (
              <tr key={`${q.studentId}:${q.courseId}`} className="border-b align-top">
                <td className="px-3 py-2">
                  {q.studentName}
                  <span className="block text-xs text-muted">{q.studentEmail ?? "—"}</span>
                </td>
                <td className="px-3 py-2">{q.courseTitle}</td>
                <td className="px-3 py-2">{formatDate(q.completedAt)}</td>
                <td className="px-3 py-2">
                  <form action={issueMissingCertificateAction}>
                    <input type="hidden" name="student_id" value={q.studentId} />
                    <input type="hidden" name="course_id" value={q.courseId} />
                    <button type="submit" className="rounded-md border px-2 py-1 text-xs">
                      Issue certificate
                    </button>
                  </form>
                </td>
              </tr>
            ))}
            {qualified.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-3 py-6 text-center text-muted">
                  Every qualified student already has a certificate.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <h2 className="text-lg font-bold">All certificates</h2>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[1080px] text-left text-sm">
          <thead>
            <tr className="border-b bg-gray-50 text-xs uppercase tracking-wide text-muted">
              <th className="px-3 py-2">Recipient</th>
              <th className="px-3 py-2">Course</th>
              <th className="px-3 py-2">Number</th>
              <th className="px-3 py-2">Issued</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Email</th>
              <th className="px-3 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {certificates.map((c) => (
              <tr key={c.id} className="border-b align-top">
                <td className="px-3 py-2">
                  {c.recipientName}
                  <span className="block text-xs text-muted">{c.studentEmail ?? "—"}</span>
                </td>
                <td className="px-3 py-2">{c.courseTitle ?? "—"}</td>
                <td className="px-3 py-2 font-mono text-xs">{c.certificateNumber}</td>
                <td className="px-3 py-2">{formatDate(c.issuedAt)}</td>
                <td className="px-3 py-2">{c.isValid ? "Valid" : "Revoked"}</td>
                <td className="px-3 py-2">
                  {c.emailStatus ? (EMAIL_LABEL[c.emailStatus] ?? c.emailStatus) : "Not tracked"}
                  <span className="block text-xs text-muted">
                    {c.emailAttempts} attempt{c.emailAttempts === 1 ? "" : "s"}
                    {c.emailError ? ` · ${c.emailError}` : ""}
                  </span>
                </td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-1.5">
                    {c.isValid ? (
                      <>
                        <a
                          href={`/api/certificates/${c.id}/pdf?inline=1`}
                          className="rounded-md border px-2 py-1 text-xs"
                          target="_blank"
                          rel="noreferrer"
                        >
                          View
                        </a>
                        <a href={`/api/certificates/${c.id}/pdf`} className="rounded-md border px-2 py-1 text-xs">
                          Download PDF
                        </a>
                      </>
                    ) : null}
                    <Link
                      href={`/verify/${c.certificateNumber}`}
                      className="rounded-md border px-2 py-1 text-xs"
                      target="_blank"
                    >
                      Verify
                    </Link>
                    {c.isValid ? (
                      <>
                        <form action={regenerateCertificateAction}>
                          <input type="hidden" name="certificate_id" value={c.id} />
                          <button type="submit" className="rounded-md border px-2 py-1 text-xs">
                            Regenerate
                          </button>
                        </form>
                        <form action={resendCertificateEmailAction}>
                          <input type="hidden" name="certificate_id" value={c.id} />
                          <button type="submit" className="rounded-md border px-2 py-1 text-xs">
                            Resend email
                          </button>
                        </form>
                        <RevokeCertificateButton
                          action={revokeCertificateAction}
                          certificateId={c.id}
                          certificateNumber={c.certificateNumber}
                        />
                      </>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
            {certificates.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-muted">
                  No certificates issued yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
