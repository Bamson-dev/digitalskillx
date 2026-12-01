import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import QRCode from "qrcode";
import {
  CERTIFICATE_COLORS,
  formatCertificateDate,
  type CertificateDesignData,
} from "@/lib/certificate-design";
import { ORG } from "@/lib/org";
import type { CertificateSubjectKind } from "@/lib/learn-certificate-shared";

export type CertificatePdfInput = {
  recipientName: string;
  courseTitle: string;
  certificateNumber: string;
  issuedAt: string;
  /** Completion date; falls back to the issue date when unknown. */
  completedAt?: string | null;
  verifyUrl: string;
  kind?: CertificateSubjectKind;
  creatorName?: string | null;
};

/** A4 landscape in PostScript points. */
export const CERTIFICATE_PAGE = { width: 842, height: 595 } as const;

export type CertificatePdfTextRun = {
  text: string;
  x: number;
  y: number;
  size: number;
  font: "helvetica" | "helveticaBold" | "times" | "timesBold" | "timesItalic";
  align: "left" | "center" | "right";
  color: { r: number; g: number; b: number };
};

export type CertificatePdfPlan = {
  pageWidth: number;
  pageHeight: number;
  texts: CertificatePdfTextRun[];
  /** The exact string the embedded QR code encodes. */
  qrVerifyUrl: string;
  qr: { x: number; y: number; size: number };
};

function hexToRgb(hex: string) {
  const n = parseInt(hex.replace("#", ""), 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

const CHARCOAL = hexToRgb(CERTIFICATE_COLORS.charcoal);
const GOLD = hexToRgb(CERTIFICATE_COLORS.gold);
const GOLD_DARK = hexToRgb(CERTIFICATE_COLORS.goldDark);
const MUTED = hexToRgb(CERTIFICATE_COLORS.muted);

/**
 * The full layout of the certificate as data — shared by the PDF renderer
 * and the certification tests, so what is tested is exactly what is drawn.
 * Formal A4-landscape design: double border, brand header, CERTIFICATE OF
 * COMPLETION, the learner's name as the most prominent element, course title,
 * completion + issue dates, certificate number, a typed issuer block (no
 * signature, no invented signatory) and the verification QR + URL.
 */
export function certificatePdfPlan(input: CertificatePdfInput): CertificatePdfPlan {
  const { width, height } = CERTIFICATE_PAGE;
  const centerX = width / 2;
  const isLearningPath = input.kind === "learning_path";
  const completedLabel = formatCertificateDate(input.completedAt ?? input.issuedAt);
  const issuedLabel = formatCertificateDate(input.issuedAt);

  const texts: CertificatePdfTextRun[] = [];
  const center = (
    text: string,
    y: number,
    size: number,
    font: CertificatePdfTextRun["font"],
    color = CHARCOAL,
  ) => texts.push({ text, x: centerX, y, size, font, align: "center", color });
  const left = (
    text: string,
    x: number,
    y: number,
    size: number,
    font: CertificatePdfTextRun["font"],
    color = CHARCOAL,
  ) => texts.push({ text, x, y, size, font, align: "left", color });
  const right = (
    text: string,
    x: number,
    y: number,
    size: number,
    font: CertificatePdfTextRun["font"],
    color = CHARCOAL,
  ) => texts.push({ text, x, y, size, font, align: "right", color });

  // Header — brand.
  center("DIGITALSKILLX", 498, 15, "helveticaBold", GOLD_DARK);
  center("CERTIFICATE OF COMPLETION", 458, 29, "timesBold");

  // Statement + learner + course.
  center("This certifies that", 408, 13, "timesItalic", MUTED);
  center(input.recipientName, 362, 34, "timesBold");
  center(
    isLearningPath ? "has successfully completed the DigitalSkillX learning path" : "has successfully completed the course",
    322,
    13,
    "timesItalic",
    MUTED,
  );
  center(input.courseTitle, 288, 19, "helveticaBold");
  if (isLearningPath && input.creatorName?.trim()) {
    center(`Lessons by ${input.creatorName.trim()} on YouTube`, 264, 10, "helvetica", MUTED);
  }

  // Footer band — typed issuer block (left).
  left("ISSUED BY", 84, 148, 8, "helveticaBold", GOLD_DARK);
  left(ORG.platformName, 84, 128, 12, "helveticaBold");
  left(ORG.name, 84, 112, 10, "helvetica", MUTED);
  left(ORG.rc, 84, 98, 9, "helvetica", MUTED);

  // Footer band — record details (center).
  center(`Completed: ${completedLabel}`, 148, 10.5, "helvetica");
  center(`Issued: ${issuedLabel}`, 130, 10.5, "helvetica");
  center(`Certificate No. ${input.certificateNumber}`, 112, 10.5, "helveticaBold");

  // Footer band — verification (right; QR image sits above these lines).
  right("Scan to verify", 758, 84, 9, "helveticaBold", GOLD_DARK);
  right(input.verifyUrl, 758, 70, 7.5, "helvetica", MUTED);
  if (isLearningPath) {
    center(
      "DigitalSkillX certifies completion of this learning path, not partnership with the creator.",
      46,
      7.5,
      "helvetica",
      MUTED,
    );
  }

  return {
    pageWidth: width,
    pageHeight: height,
    texts,
    qrVerifyUrl: input.verifyUrl,
    qr: { x: 676, y: 92, size: 82 },
  };
}

/** PNG bytes of the QR code encoding exactly `verifyUrl`. */
export async function certificateQrPngBuffer(verifyUrl: string): Promise<Buffer> {
  return QRCode.toBuffer(verifyUrl, { type: "png", width: 240, margin: 1 });
}

/**
 * Render the certificate design (certificatePdfPlan) as a true A4-landscape
 * PDF: vector text via pdf-lib standard fonts, QR as an embedded PNG image.
 * Not a screenshot. Serverless-safe; no external font files.
 */
export async function generateCertificatePdfBuffer(
  input: CertificatePdfInput,
): Promise<Buffer> {
  const plan = certificatePdfPlan(input);
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([plan.pageWidth, plan.pageHeight]);
  const { width, height } = page.getSize();

  const fonts: Record<CertificatePdfTextRun["font"], PDFFont> = {
    helvetica: await pdfDoc.embedFont(StandardFonts.Helvetica),
    helveticaBold: await pdfDoc.embedFont(StandardFonts.HelveticaBold),
    times: await pdfDoc.embedFont(StandardFonts.TimesRoman),
    timesBold: await pdfDoc.embedFont(StandardFonts.TimesRomanBold),
    timesItalic: await pdfDoc.embedFont(StandardFonts.TimesRomanItalic),
  };

  const paper = hexToRgb(CERTIFICATE_COLORS.paper);
  page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(paper.r, paper.g, paper.b) });

  // Elegant double border: charcoal outer, gold inner.
  page.drawRectangle({
    x: 30,
    y: 30,
    width: width - 60,
    height: height - 60,
    borderColor: rgb(CHARCOAL.r, CHARCOAL.g, CHARCOAL.b),
    borderWidth: 2.5,
  });
  page.drawRectangle({
    x: 42,
    y: 42,
    width: width - 84,
    height: height - 84,
    borderColor: rgb(GOLD.r, GOLD.g, GOLD.b),
    borderWidth: 1,
  });
  // Gold rule under the title and above the footer band.
  page.drawLine({
    start: { x: width / 2 - 130, y: 442 },
    end: { x: width / 2 + 130, y: 442 },
    thickness: 1.5,
    color: rgb(GOLD.r, GOLD.g, GOLD.b),
  });
  page.drawLine({
    start: { x: 72, y: 172 },
    end: { x: width - 72, y: 172 },
    thickness: 0.75,
    color: rgb(GOLD.r, GOLD.g, GOLD.b),
  });

  for (const run of plan.texts) {
    const font = fonts[run.font];
    const textWidth = font.widthOfTextAtSize(run.text, run.size);
    const x = run.align === "center" ? run.x - textWidth / 2 : run.align === "right" ? run.x - textWidth : run.x;
    page.drawText(run.text, {
      x,
      y: run.y,
      size: run.size,
      font,
      color: rgb(run.color.r, run.color.g, run.color.b),
    });
  }

  // Verification QR code as an embedded image.
  const qrPng = await certificateQrPngBuffer(plan.qrVerifyUrl);
  const qrImage = await pdfDoc.embedPng(qrPng);
  page.drawImage(qrImage, { x: plan.qr.x, y: plan.qr.y, width: plan.qr.size, height: plan.qr.size });

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

/** Design-data entry point: build a PDF directly from the shared design model. */
export async function generateCertificatePdfFromDesign(
  data: CertificateDesignData,
): Promise<Buffer> {
  return generateCertificatePdfBuffer({
    recipientName: data.recipientName,
    courseTitle: data.courseTitle,
    certificateNumber: data.certificateNumber,
    issuedAt: data.issuedAt,
    completedAt: data.completedAt,
    verifyUrl: data.verifyUrl,
    kind: data.kind,
    creatorName: data.creatorName,
  });
}
