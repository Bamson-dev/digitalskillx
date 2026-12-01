import { ORG, siteUrl } from "@/lib/org";

/**
 * Shared certificate design model — ONE data model feeding both renderers
 * (the web certificate document and the pdf-lib PDF), so the on-screen
 * certificate, the downloaded PDF, the email attachment and the public
 * verification page can never drift apart. All values come from the actual
 * certificate record; nothing is invented here.
 *
 * Forbidden on the certificate by policy: course duration, learning hours,
 * grades, accreditation claims, signatures and signatory names. The issuer
 * block is typed text built only from lib/org.ts.
 */

export const CERTIFICATE_COLORS = {
  paper: "#FBF9F3",
  charcoal: "#2C2C2A",
  gold: "#C08A22",
  goldDark: "#9A6B12",
  muted: "#6B675E",
} as const;

export type CertificateDesignData = {
  recipientName: string;
  courseTitle: string;
  /** ISO date the student completed (falls back to the issue date upstream). */
  completedAt: string | null;
  issuedAt: string;
  certificateNumber: string;
  /** Canonical public verification URL — the QR code encodes exactly this. */
  verifyUrl: string;
  /** e.g. "DigitalSkillX | Pdigital MarketStore Ltd" (lib/org.ts, unchanged). */
  issuerOrg: string;
  platformName: string;
  registration: string;
  kind: "course" | "learning_path";
  creatorName?: string | null;
};

export function certificateVerifyUrl(certificateNumber: string): string {
  return `${siteUrl()}/verify/${certificateNumber}`;
}

export function certificateViewUrl(certificateId: string): string {
  return `${siteUrl()}/certificates/${certificateId}`;
}

export function buildCertificateDesignData(input: {
  recipientName: string;
  courseTitle: string;
  completedAt?: string | null;
  issuedAt: string;
  certificateNumber: string;
  verifyUrl: string;
  kind?: "course" | "learning_path";
  creatorName?: string | null;
}): CertificateDesignData {
  return {
    recipientName: input.recipientName,
    courseTitle: input.courseTitle,
    completedAt: input.completedAt ?? null,
    issuedAt: input.issuedAt,
    certificateNumber: input.certificateNumber,
    verifyUrl: input.verifyUrl,
    issuerOrg: ORG.certificateOrg,
    platformName: ORG.platformName,
    registration: ORG.rc,
    kind: input.kind ?? "course",
    creatorName: input.creatorName ?? null,
  };
}

export function formatCertificateDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** `DigitalSkillX-Certificate-<Course-Title-Slug>.pdf` */
export function certificatePdfFilename(courseTitle: string): string {
  const slug = courseTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `DigitalSkillX-Certificate-${slug || "certificate"}.pdf`;
}

/** A revoked certificate (is_valid = false) must never produce a PDF. */
export function certificateDownloadAllowed(cert: { isValid: boolean }): boolean {
  return cert.isValid === true;
}
