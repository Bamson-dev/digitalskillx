import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { getStudentCertificateById } from "@/lib/student-certificates";
import { loadCertificateById } from "@/lib/certificate-verify-core";
import { generateCertificatePdfBuffer } from "@/lib/certificate-pdf";
import {
  certificateDownloadAllowed,
  certificatePdfFilename,
  certificateVerifyUrl,
} from "@/lib/certificate-design";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/certificates/[id]/pdf — download the genuine A4-landscape PDF
 * certificate. Authorised for the certificate's owner (via the canonical
 * student loader) or an admin. Revoked certificates are refused. The PDF is
 * rendered fresh from the certificate record — the same record behind the
 * web view and the public verification page.
 */
export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not authenticated." }, { status: 401 });

  const admin = await createAdminClientAsync(supabase);
  const { data: profile } = await admin
    .from("profiles")
    .select("id, role")
    .eq("id", user.id)
    .maybeSingle();

  let doc: {
    recipientName: string;
    courseTitle: string;
    completedAt: string | null;
    issuedAt: string;
    certificateNumber: string;
    isValid: boolean;
    kind: "course" | "learning_path";
    creatorName: string | null;
  } | null = null;

  if (profile?.role === "admin") {
    const record = await loadCertificateById(admin as never, params.id);
    if (record) {
      doc = {
        recipientName: record.recipientName,
        courseTitle: record.subjectTitle,
        completedAt: record.completedAt,
        issuedAt: record.issuedAt,
        certificateNumber: record.certificateNumber,
        isValid: record.isValid,
        kind: record.kind,
        creatorName: record.creatorName,
      };
    }
  } else {
    const cert = await getStudentCertificateById(user.id, params.id);
    if (cert) {
      doc = {
        recipientName: cert.recipientName,
        courseTitle: cert.courseTitle,
        completedAt: cert.completedAt,
        issuedAt: cert.issuedAt,
        certificateNumber: cert.certificateNumber,
        isValid: cert.isValid,
        kind: cert.kind,
        creatorName: null,
      };
    }
  }

  if (!doc) return NextResponse.json({ error: "Certificate not found." }, { status: 404 });
  if (!certificateDownloadAllowed(doc)) {
    return NextResponse.json({ error: "This certificate has been revoked." }, { status: 403 });
  }

  const verifyUrl = certificateVerifyUrl(doc.certificateNumber);
  const pdf = await generateCertificatePdfBuffer({
    recipientName: doc.recipientName,
    courseTitle: doc.courseTitle,
    certificateNumber: doc.certificateNumber,
    issuedAt: doc.issuedAt,
    completedAt: doc.completedAt,
    verifyUrl,
    kind: doc.kind,
    creatorName: doc.creatorName,
  });

  const inline = request.nextUrl.searchParams.get("inline") === "1";
  return new NextResponse(new Uint8Array(pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${certificatePdfFilename(doc.courseTitle)}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
