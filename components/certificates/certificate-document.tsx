import Image from "next/image";
import { certificateFont } from "@/components/certificates/certificate-font";
import type { CertificateRenderData } from "@/components/certificates/certificate-types";
import { CERTIFICATE_COLORS } from "@/lib/certificate-design";
import { ORG } from "@/lib/org";
import { formatDate } from "@/lib/utils";
import { PATH_CERTIFICATE_ATTRIBUTION } from "@/lib/learn-certificate-shared";

const { paper: BG, charcoal: INK, gold: GOLD, goldDark: GOLD_DARK, muted: MUTED } = CERTIFICATE_COLORS;

/**
 * THE certificate — the formal A4-landscape document shared by the student
 * view (and print). It renders the same design model as the PDF
 * (lib/certificate-design.ts): elegant double border, DigitalSkillX branding,
 * CERTIFICATE OF COMPLETION, the learner's name as the most prominent
 * element, exact course title, completion + issue dates, certificate number,
 * a typed issuer block (no signature, no invented signatory), and the
 * verification QR code with the verify URL printed beneath it.
 *
 * Responsive: type scales with clamp() so the document reads correctly on a
 * phone and on a desktop while keeping the A4 landscape ratio.
 */
export function CertificateDocument({
  studentName,
  courseName,
  issuedAt,
  completedAt,
  certificateNumber,
  qrDataUrl,
  rootId,
  kind,
  verifyUrl,
  creatorName,
}: CertificateRenderData) {
  const isLearningPath = kind === "learning_path";
  return (
    <div
      id={rootId}
      data-certificate-document
      className={certificateFont.className}
      style={{
        position: "relative",
        aspectRatio: "1.414 / 1",
        width: "100%",
        maxWidth: "56rem",
        margin: "0 auto",
        background: BG,
        padding: "clamp(0.5rem, 2vw, 1.25rem)",
        boxSizing: "border-box",
        printColorAdjust: "exact",
        WebkitPrintColorAdjust: "exact",
      }}
    >
      <div
        style={{
          height: "100%",
          border: `2px solid ${INK}`,
          padding: "0.3rem",
          boxSizing: "border-box",
        }}
      >
        <div
          style={{
            height: "100%",
            border: `1px solid ${GOLD}`,
            padding: "clamp(0.9rem, 3.5vw, 2.25rem)",
            boxSizing: "border-box",
            display: "flex",
            flexDirection: "column",
            textAlign: "center",
            color: INK,
          }}
        >
          <p
            style={{
              margin: 0,
              fontSize: "clamp(0.6rem, 1.8vw, 0.8rem)",
              fontWeight: 700,
              letterSpacing: "0.34em",
              textTransform: "uppercase",
              color: GOLD_DARK,
              fontFamily: "ui-sans-serif, system-ui, sans-serif",
            }}
          >
            {ORG.platformName}
          </p>
          <h1
            style={{
              margin: "clamp(0.4rem, 1.6vw, 0.9rem) 0 0",
              fontSize: "clamp(1.15rem, 3.6vw, 2rem)",
              fontWeight: 700,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
            }}
          >
            Certificate of Completion
          </h1>
          <div
            aria-hidden
            style={{
              width: "34%",
              height: 2,
              background: GOLD,
              margin: "clamp(0.4rem, 1.4vw, 0.8rem) auto 0",
            }}
          />

          <p
            style={{
              margin: "clamp(0.6rem, 2vw, 1.1rem) 0 0",
              fontSize: "clamp(0.7rem, 1.9vw, 0.95rem)",
              fontStyle: "italic",
              color: MUTED,
            }}
          >
            This certifies that
          </p>
          <p
            style={{
              margin: "clamp(0.25rem, 1vw, 0.5rem) 0 0",
              fontSize: "clamp(1.5rem, 5.2vw, 2.75rem)",
              fontWeight: 700,
              lineHeight: 1.15,
              color: INK,
            }}
          >
            {studentName}
          </p>
          <div
            aria-hidden
            style={{
              width: "46%",
              height: 1,
              background: `${GOLD}88`,
              margin: "clamp(0.35rem, 1.2vw, 0.65rem) auto 0",
            }}
          />
          <p
            style={{
              margin: "clamp(0.5rem, 1.8vw, 0.95rem) 0 0",
              fontSize: "clamp(0.7rem, 1.9vw, 0.95rem)",
              fontStyle: "italic",
              color: MUTED,
            }}
          >
            {isLearningPath
              ? "has successfully completed the DigitalSkillX learning path"
              : "has successfully completed the course"}
          </p>
          <p
            style={{
              margin: "clamp(0.2rem, 0.8vw, 0.4rem) 0 0",
              fontSize: "clamp(0.95rem, 2.8vw, 1.45rem)",
              fontWeight: 600,
              fontFamily: "ui-sans-serif, system-ui, sans-serif",
            }}
          >
            {courseName}
          </p>
          {isLearningPath && creatorName?.trim() ? (
            <p
              style={{
                margin: "0.3rem 0 0",
                fontSize: "clamp(0.6rem, 1.6vw, 0.75rem)",
                color: MUTED,
                fontFamily: "ui-sans-serif, system-ui, sans-serif",
              }}
            >
              Lessons by {creatorName.trim()} on YouTube
            </p>
          ) : null}

          <div
            style={{
              display: "flex",
              alignItems: "flex-end",
              justifyContent: "space-between",
              gap: "1rem",
              marginTop: "auto",
              paddingTop: "clamp(0.6rem, 2vw, 1.25rem)",
              borderTop: `1px solid ${GOLD}55`,
              fontFamily: "ui-sans-serif, system-ui, sans-serif",
              fontSize: "clamp(0.55rem, 1.5vw, 0.72rem)",
              color: INK,
            }}
          >
            <div style={{ textAlign: "left" }}>
              <p style={{ margin: 0, color: GOLD_DARK, fontWeight: 700, letterSpacing: "0.14em", textTransform: "uppercase" }}>
                Issued by
              </p>
              <p style={{ margin: "0.3rem 0 0", fontWeight: 700, fontSize: "clamp(0.65rem, 1.8vw, 0.85rem)" }}>
                {ORG.platformName}
              </p>
              <p style={{ margin: "0.15rem 0 0", color: MUTED }}>{ORG.name}</p>
              <p style={{ margin: "0.15rem 0 0", color: MUTED }}>{ORG.rc}</p>
            </div>

            <div style={{ textAlign: "center" }}>
              <p style={{ margin: 0 }}>
                Completed: <strong>{formatDate(completedAt ?? issuedAt)}</strong>
              </p>
              <p style={{ margin: "0.3rem 0 0" }}>
                Issued: <strong>{formatDate(issuedAt)}</strong>
              </p>
              <p style={{ margin: "0.3rem 0 0" }}>
                Certificate No.{" "}
                <span style={{ fontFamily: "ui-monospace, monospace", fontWeight: 700 }}>{certificateNumber}</span>
              </p>
            </div>

            <div style={{ textAlign: "right" }}>
              <Image
                src={qrDataUrl}
                alt="Verification QR code"
                width={92}
                height={92}
                unoptimized
                style={{ marginLeft: "auto" }}
              />
              <p style={{ margin: "0.3rem 0 0", color: GOLD_DARK, fontWeight: 700 }}>Scan to verify</p>
              {verifyUrl ? (
                <p style={{ margin: "0.15rem 0 0", color: MUTED, wordBreak: "break-all", maxWidth: "13rem" }}>
                  {verifyUrl}
                </p>
              ) : null}
            </div>
          </div>

          {isLearningPath ? (
            <p
              style={{
                margin: "0.6rem 0 0",
                fontSize: "clamp(0.5rem, 1.3vw, 0.62rem)",
                color: MUTED,
                fontFamily: "ui-sans-serif, system-ui, sans-serif",
              }}
            >
              {PATH_CERTIFICATE_ATTRIBUTION}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
