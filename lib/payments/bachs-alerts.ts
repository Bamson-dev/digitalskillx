/**
 * Owner email alerts for the Bachs international funnel.
 *
 * Three triggers: (a) an international payment is held, (b) a Bachs
 * webhook fails (signature or processing), (c) enrolment fails after a
 * verified payment. Pure core with injected sender + clock so offline
 * tests can drive every trigger and the rate limit.
 *
 * Rate limiting: webhook-failure alerts are capped at one per failure
 * type per hour, so signature spam cannot flood the inbox. Held and
 * enrolment alerts dedupe per reference + reason for one hour, so each
 * distinct paid buyer still alerts exactly once per incident window.
 * Alert copy is plain and factual: reference, reason, admin link, and
 * a masked customer email in the body only, never in the subject.
 */

export const BACHS_ALERT_RECIPIENT = "bamzonline1@gmail.com";

export type BachsAlertKind =
  | "held"
  | "webhook_failure"
  | "enrolment_failure"
  | "checkout_failure";

export type BachsAlertInput = {
  kind: BachsAlertKind;
  /** Machine reason code, e.g. amount_mismatch, invalid_signature. */
  reason: string;
  reference?: string | null;
  customerEmail?: string | null;
  detail?: string | null;
};

export type BachsAlertDeps = {
  now: () => number;
  siteUrl: string;
  sendEmail: (params: {
    to: string;
    subject: string;
    html: string;
    idempotencyKey: string;
    tags: Array<{ name: string; value: string }>;
  }) => Promise<{ messageId?: string; error?: string; skipped?: boolean }>;
  /** Shared last-sent map (module-level in production). */
  lastSentAt: Map<string, number>;
};

const RATE_LIMIT_MS = 60 * 60_000;

export function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const [local, domain] = email.split("@");
  if (!local || !domain) return null;
  const head = local.slice(0, 2);
  return `${head}${"*".repeat(Math.max(local.length - 2, 1))}@${domain}`;
}

function esc(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const TITLES: Record<BachsAlertKind, string> = {
  held: "International payment held for review",
  webhook_failure: "Bachs webhook failure",
  enrolment_failure: "Enrolment failed after verified payment",
  checkout_failure: "Bachs checkout could not start",
};

export function renderBachsAlert(input: BachsAlertInput, siteUrl: string) {
  const base = siteUrl.replace(/\/$/, "");
  const adminUrl =
    input.kind === "webhook_failure"
      ? `${base}/admin/purchase-emails`
      : `${base}/admin/purchase-emails`;
  const masked = maskEmail(input.customerEmail);
  const rows: Array<[string, string]> = [
    ["Reason", input.reason],
    ...(input.reference ? [["Reference", input.reference] as [string, string]] : []),
    ...(masked ? [["Customer", masked] as [string, string]] : []),
    ...(input.detail ? [["Detail", input.detail.slice(0, 300)] as [string, string]] : []),
  ];
  const subject = `[DigitalSkillX] ${TITLES[input.kind]}: ${input.reason}`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<div style="max-width:600px;margin:0 auto;padding:28px 18px;background:#ffffff">
<p style="margin:0 0 14px;font-size:15px;line-height:1.7">Hey Bamidele,</p>
<p style="margin:0 0 14px;font-size:15px;line-height:1.7">${esc(TITLES[input.kind])}. Here is what the system recorded, so you can act on it quickly.</p>
${rows.map(([k, v]) => `<p style="margin:0 0 8px;font-size:14px;line-height:1.6"><strong>${esc(k)}:</strong> ${esc(v)}</p>`).join("\n")}
<p style="margin:14px 0 0;font-size:15px;line-height:1.7">Open the admin here: <a href="${esc(adminUrl)}" style="color:#dc2626;font-weight:bold">${esc(adminUrl)}</a></p>
<p style="margin:14px 0 0;font-size:15px;line-height:1.7">No buyer has been enrolled on a guess, and nothing has been charged twice. Held payments keep their full record until they are completed.</p>
</div></body></html>`;
  return { subject, html };
}

function rateLimitKey(input: BachsAlertInput): string {
  if (input.kind === "webhook_failure" || input.kind === "checkout_failure")
    return `${input.kind}:${input.reason}`;
  return `${input.kind}:${input.reference ?? "unknown"}:${input.reason}`;
}

/**
 * Send one alert unless the same incident alerted within the last hour.
 * Never throws: alerting must not break webhook processing.
 */
export async function sendBachsAlert(
  deps: BachsAlertDeps,
  input: BachsAlertInput,
): Promise<{ sent: boolean; suppressed?: boolean; error?: string }> {
  try {
    const now = deps.now();
    const key = rateLimitKey(input);
    const last = deps.lastSentAt.get(key);
    if (last !== undefined && now - last < RATE_LIMIT_MS) {
      return { sent: false, suppressed: true };
    }
    const { subject, html } = renderBachsAlert(input, deps.siteUrl);
    const result = await deps.sendEmail({
      to: BACHS_ALERT_RECIPIENT,
      subject,
      html,
      idempotencyKey: `bachs-alert/${key}/${Math.floor(now / RATE_LIMIT_MS)}`,
      tags: [
        { name: "category", value: "bachs_alert" },
        { name: "kind", value: input.kind },
      ],
    });
    if (result.messageId) {
      deps.lastSentAt.set(key, now);
      return { sent: true };
    }
    return { sent: false, error: result.error ?? "alert_send_failed" };
  } catch (err) {
    return { sent: false, error: err instanceof Error ? err.message : "alert_error" };
  }
}
