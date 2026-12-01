import type { Metadata } from "next";
import Link from "next/link";
import { BadgeCheck, Ban, SearchX } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadCertificateByNumber, type VerifiedCertificate } from "@/lib/certificate-verify-core";
import { ORG, siteUrl } from "@/lib/org";
import { formatDate } from "@/lib/utils";
import { CertificateShareButton } from "@/components/certificate-share-button";
import { PATH_CERTIFICATE_ATTRIBUTION } from "@/lib/learn-certificate-shared";

export const dynamic = "force-dynamic";

async function loadCertificate(number: string): Promise<VerifiedCertificate | null> {
  const supabase = createAdminClient();
  return loadCertificateByNumber(supabase as never, number);
}

export async function generateMetadata({ params }: { params: { number: string } }): Promise<Metadata> {
  const cert = await loadCertificate(params.number);
  if (!cert || !cert.isValid) {
    return {
      title: "Verify certificate",
      robots: { index: false, follow: false },
    };
  }
  const url = `${siteUrl()}/verify/${cert.certificateNumber}`;
  const description = `Verify this DigitalSkillX certificate for ${cert.subjectTitle}.`;
  return {
    title: `Certificate · ${cert.subjectTitle}`,
    description,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { title: `DigitalSkillX certificate · ${cert.subjectTitle}`, description, url },
  };
}

export default async function VerifyPage({ params }: { params: { number: string } }) {
  const cert = await loadCertificate(params.number);
  const checkedAt = new Date().toISOString();
  const verifyUrl = `${siteUrl()}/verify/${params.number}`;
  const isLearningPath = cert?.kind === "learning_path";

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-brand-50 px-4 py-10">
      <Link href="/" className="mb-2 text-2xl font-bold tracking-tight text-brand">
        DigitalSkillX
      </Link>
      <p className="mb-8 text-xs uppercase tracking-[0.2em] text-muted">Certificate verification</p>

      <div className="w-full max-w-md rounded-2xl border border-app bg-white p-8 text-center shadow-sm">
        {!cert ? (
          <>
            <SearchX className="mx-auto h-14 w-14 text-red-600" />
            <h1 className="mt-4 text-2xl font-bold text-red-700">Certificate not found</h1>
            <p className="mt-3 text-sm text-muted">
              We couldn&apos;t find a certificate with number{" "}
              <span className="font-mono">{params.number}</span>. Check the number and try again.
            </p>
          </>
        ) : !cert.isValid ? (
          <>
            <Ban className="mx-auto h-14 w-14 text-red-600" />
            <h1 className="mt-4 text-2xl font-bold text-red-700">Revoked certificate</h1>
            <p className="mt-3 text-sm text-muted">
              This certificate was issued by DigitalSkillX but has been revoked and is no longer
              valid.
            </p>
            <dl className="mt-6 space-y-3 text-left text-sm">
              <Row label="Learner" value={cert.recipientName} />
              <Row label={isLearningPath ? "Learning path" : "Course"} value={cert.subjectTitle} />
              <Row label="Certificate №" value={cert.certificateNumber} mono />
              <Row label="Status" value="Revoked" />
            </dl>
          </>
        ) : (
          <>
            <BadgeCheck className="mx-auto h-14 w-14 text-green-600" />
            <h1 className="mt-4 text-2xl font-bold text-green-700">Valid certificate</h1>
            <dl className="mt-6 space-y-3 text-left text-sm">
              <Row label="Learner" value={cert.recipientName} />
              <Row label={isLearningPath ? "Learning path" : "Course"} value={cert.subjectTitle} />
              {cert.creatorName ? <Row label="Creator" value={cert.creatorName} /> : null}
              <Row label="Completed" value={formatDate(cert.completedAt ?? cert.issuedAt)} />
              <Row label="Issued" value={formatDate(cert.issuedAt)} />
              <Row label="Certificate №" value={cert.certificateNumber} mono />
              <Row label="Issued by" value={ORG.certificateOrg} />
              <Row label="Status" value="Verified" />
            </dl>
            {isLearningPath ? (
              <p className="mt-4 text-left text-xs leading-relaxed text-muted">{PATH_CERTIFICATE_ATTRIBUTION}</p>
            ) : null}
            <div className="mt-6 flex flex-col items-center gap-3 print:hidden">
              <Link
                href={`/certificates/${cert.id}`}
                className="inline-flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white"
              >
                View certificate
              </Link>
              <CertificateShareButton
                verifyUrl={verifyUrl}
                courseTitle={cert.subjectTitle}
                kind={cert.kind}
              />
              <Link href="/learn" className="text-sm text-brand hover:underline">
                Explore free learning
              </Link>
              {cert.learningPathSlug ? (
                <Link href={`/learn/${cert.learningPathSlug}`} className="text-sm text-brand hover:underline">
                  View this learning path
                </Link>
              ) : null}
            </div>
          </>
        )}
        <p className="mt-6 text-xs text-muted">
          Verified {formatDate(checkedAt, { dateStyle: "medium", timeStyle: "short" })}
        </p>
      </div>

      <p className="mt-6 text-xs text-muted">
        {ORG.footer} · {ORG.rc}
      </p>
    </main>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-4 border-b border-app pb-2">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className={`min-w-0 break-words text-right ${mono ? "font-mono font-medium" : "font-medium"}`}>
        {value}
      </dd>
    </div>
  );
}
