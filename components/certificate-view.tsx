import { CertificateDocument } from "@/components/certificates/certificate-document";

/**
 * The student's certificate — the formal A4-landscape document
 * (components/certificates/certificate-document.tsx), rendering the shared
 * design model (lib/certificate-design.ts) that the PDF renderer uses.
 */
export function CertificateView({
  studentName,
  courseName,
  completedAt,
  issuedAt,
  certificateNumber,
  qrDataUrl,
  kind = "course",
  verifyUrl,
  creatorName,
}: {
  studentName: string;
  courseName: string;
  completedAt: string | null;
  issuedAt: string;
  certificateNumber: string;
  qrDataUrl: string;
  kind?: "course" | "learning_path";
  verifyUrl?: string;
  creatorName?: string | null;
}) {
  return (
    <CertificateDocument
      rootId="certificate"
      studentName={studentName}
      courseName={courseName}
      completedAt={completedAt}
      issuedAt={issuedAt}
      certificateNumber={certificateNumber}
      qrDataUrl={qrDataUrl}
      organizationName="DigitalSkillX"
      kind={kind}
      verifyUrl={verifyUrl}
      creatorName={creatorName}
    />
  );
}
