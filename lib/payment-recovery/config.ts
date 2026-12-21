/**
 * Payment recovery configuration. Pure: no server imports, so tests can load it.
 * Business details are fixed. Timings and the master switch come from env.
 */

export const RECOVERY_BUSINESS = {
  name: "DigitalSkillX",
  bankTransferEnabled: true,
  bankName: "OPay",
  bankAccountNumber: "9067285890",
  bankAccountName: "Bamidele Oyelami",
  whatsappLocal: "09023986992",
  whatsappIntl: "2349023986992",
  timezone: "Africa/Lagos",
  currency: "NGN",
} as const;

/**
 * Sender for payment-recovery emails only. The letters are written and
 * signed by Bamidele personally, so the display name matches the signature.
 * Override with the PAYMENT_RECOVERY_FROM env var; every other mail type
 * (purchase emails, auth, announcements) keeps the global Resend sender.
 */
export const RECOVERY_FROM_DEFAULT = "Bamidele Oyelami <courses@digitalskillx.com>";

export function recoveryFromAddress(
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
) {
  return env.PAYMENT_RECOVERY_FROM?.trim() || RECOVERY_FROM_DEFAULT;
}

/**
 * Addresses that must never receive recovery email (internal test orders).
 * Matched case-insensitively on the full address. Enforced at group
 * creation, in the scheduler send path, and in manual sends (engine.ts).
 */
export const RECOVERY_EXCLUDED_EMAILS: readonly string[] = ["admin@digitalskillx.com"];

export function isExcludedRecoveryEmail(email: string | null | undefined) {
  if (!email) return false;
  return RECOVERY_EXCLUDED_EMAILS.includes(email.trim().toLowerCase());
}

/**
 * Recovery coverage (owner correction 2026-12-21): ONLY the AI Ads
 * Automation Masterclass (₦14,999) and the Masterclass+Profit Kit
 * bundle (₦19,999), including any future payment link for them.
 * No recovery for upsells or Agency: Vault, Profit Kit alone, Agency
 * at any price, or any other product.
 */
export function isRecoveryEligibleGroup(group: {
  provider?: string | null;
  amount_kobo: number;
  product_title?: string | null;
  product_id?: string | null;
  course_id?: string | null;
  product_context?: Record<string, unknown> | null;
}) {
  if (group.provider === "bachs") return true; // USD Masterclass/bundle sequence unchanged
  if (group.amount_kobo !== 1_499_900 && group.amount_kobo !== 1_999_900) return false;
  const key = String(group.product_context?.external_product_key ?? "").toLowerCase();
  const title = (group.product_title ?? "").toLowerCase();
  return (
    key === "ai-ads-automation-masterclass" ||
    key === "ai-ads-masterclass-profit-kit" ||
    key === "generic_paystack" ||
    group.course_id === "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb" ||
    group.product_id === "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb" ||
    title.includes("ai ads automation masterclass")
  );
}

/** The one allowed recipient of the admin "send test Email 1" action. */
export const RECOVERY_TEST_RECIPIENT = "bamzonline01@gmail.com";

/** The one allowed recipient of admin USD (Bachs) test sends. */
export const USD_RECOVERY_TEST_RECIPIENT = "bamzonline1@gmail.com";

/**
 * Customer email of the dedicated admin test recovery group. A Gmail
 * plus-alias of the owner's address that does NOT own the Masterclass,
 * so the test email's tokenised retry link passes the already-paid check
 * and reaches Paystack exactly like a real abandoner's link. The test
 * email itself is always addressed to RECOVERY_TEST_RECIPIENT.
 */
export const RECOVERY_TEST_GROUP_EMAIL = "bamzonline01+recoverytest@gmail.com";

/** AI Ads Automation Masterclass course id (test-send product). */
export const RECOVERY_TEST_COURSE_ID = "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb";

/**
 * WordPress recovery payment page, kept for Nigerian products outside
 * the Masterclass/bundle/Vault/Agency rules below.
 */
export const RECOVERY_PAYMENT_PAGE_URL = "https://aimoneycode.com.ng/complete-your-payment/";

/** Masterclass/bundle recovery CTA (owner directive 2026-12-21). */
export const RECOVERY_AI_AD_PAGE_URL = "https://aimoneycode.com.ng/ai-ad/";

/** Live Paystack links kept for Vault and Agency abandoners. */
export const RECOVERY_VAULT_PAYSTACK_URL = "https://paystack.shop/pay/done-for-you-vault";
export const RECOVERY_AGENCY_BUYER_PAYSTACK_URL = "https://paystack.shop/pay/ai-ad-agency-program";
export const RECOVERY_AGENCY_PUBLIC_PAYSTACK_URL =
  "https://paystack.shop/pay/ai-ad-agency-program-public";

/**
 * The {payment_link} for a Nigerian recovery email.
 *
 * Course (₦14,999) and bundle (₦19,999) abandoners go back to the
 * /ai-ad/ sales page, tagged utm_source=email&utm_medium=recovery
 * with utm_content=recoveryN for Email N (1-30). Vault and Agency
 * abandoners keep the live Paystack link for the product (and, for
 * Agency, the price) they tried to buy. Any other Nigerian product
 * keeps the previous complete-your-payment page link.
 */
export function recoveryPaymentUrl(params: {
  amountKobo: number;
  emailNumber: number;
  productTitle?: string | null;
  productId?: string | null;
  courseId?: string | null;
  productContext?: Record<string, unknown> | null;
}) {
  const emailNumber = Math.min(Math.max(Math.trunc(params.emailNumber) || 1, 1), 30);
  const key =
    typeof params.productContext?.external_product_key === "string"
      ? params.productContext.external_product_key.toLowerCase()
      : "";
  const title = (params.productTitle ?? "").toLowerCase();
  const amount = params.amountKobo;

  const isVault =
    key.includes("vault") || title.includes("sales vault") || amount === 999_900;
  if (isVault) return RECOVERY_VAULT_PAYSTACK_URL;

  const isAgency =
    key.includes("agency") || title.includes("agency") || amount === 2_999_900 || amount === 3_999_900;
  if (isAgency) {
    return amount === 3_999_900
      ? RECOVERY_AGENCY_PUBLIC_PAYSTACK_URL
      : RECOVERY_AGENCY_BUYER_PAYSTACK_URL;
  }

  const isCourseOrBundle =
    (amount === 1_499_900 || amount === 1_999_900) &&
    (key === "ai-ads-automation-masterclass" ||
      key === "ai-ads-masterclass-profit-kit" ||
      params.courseId === RECOVERY_TEST_COURSE_ID ||
      params.productId === RECOVERY_TEST_COURSE_ID ||
      title.includes("ai ads automation masterclass"));
  if (isCourseOrBundle) {
    return `${RECOVERY_AI_AD_PAGE_URL}?utm_source=email&utm_medium=recovery&utm_content=recovery${emailNumber}`;
  }

  const slug =
    typeof params.productContext?.external_payment_page_slug === "string"
      ? params.productContext.external_payment_page_slug.trim().toLowerCase()
      : "";
  if (slug && /^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    return `https://paystack.shop/pay/${slug}`;
  }
  return `${RECOVERY_PAYMENT_PAGE_URL}?utm_source=email&utm_campaign=payment_recovery&utm_content=recovery${emailNumber}`;
}

/**
 * International (USD) recovery payment page. USD recovery emails link
 * here instead of straight to Bachs checkout: the page is dollar-only
 * (Bachs buttons for Masterclass $19.99 / Bundle $24.98 / Agency
 * $29.99) with no Nigerian payment methods. The abandoned product and
 * price ride along as query params so the page can highlight the right
 * offer. The Nigerian page above is untouched. Owner directive 2026-12-10.
 */
export const USD_RECOVERY_PAYMENT_PAGE_URL =
  "https://aimoneycode.com.ng/complete-your-payment-global/";

/** CTA URL for a USD recovery email: landing page + product/price params. */
export function usdRecoveryPaymentUrl(productKey: string, amountMinor: number) {
  const price = (amountMinor / 100).toFixed(2);
  return `${USD_RECOVERY_PAYMENT_PAGE_URL}?product=${encodeURIComponent(productKey)}&price=${price}`;
}

export type RecoveryConfig = {
  enabled: boolean;
  failedDelayMs: number;
  abandonedDelayMs: number;
  /** Hours after the first email for NGN emails 2 and 3. */
  sequenceOffsetsMs: number[];
  /** Minimum gap between two emails, so overdue sends after downtime never burst. */
  minGapMs: number;
  /** Quiet hours: emails only go out inside this Africa/Lagos window. */
  sendWindow: { startMinutes: number; endMinutes: number };
  /** Open groups close as expired this long after the final email. */
  expireAfterFinalMs: number;
  /** Re-verify cadence for unresolved attempts. */
  verifyIntervalMs: number;
  /** Stop verifying attempts older than this. */
  verifyMaxAgeMs: number;
  batchLimit: number;
  /** Steady pacing between sends so growth never bursts Resend limits. */
  sendPacingMs: number;
  /**
   * USD (Bachs) recovery SENDING gate. Default OFF: checkout.expired
   * ingestion, verification, suppression and scheduling run, but no USD
   * recovery email sends until activation sets
   * BACHS_RECOVERY_SENDING_ENABLED=1. The Nigerian sequence is
   * unaffected by this flag.
   */
  bachsSendingEnabled: boolean;
  /**
   * USD (Bachs) sending window (Africa/Lagos minutes). Defaults to
   * 08:30-20:00; override with
   * BACHS_RECOVERY_WINDOW_START_MINUTES / _END_MINUTES without touching
   * Nigerian settings.
   */
  bachsSendWindow: { startMinutes: number; endMinutes: number };
  /**
   * Max USD recovery emails sent per Africa/Lagos day. Default 50;
   * override with BACHS_RECOVERY_DAILY_CAP. 0 pauses USD sending.
   * Nigerian sending has no daily cap and is unaffected.
   */
  bachsDailyCap: number;
};

function num(env: Record<string, string | undefined>, key: string, fallback: number) {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function flag(env: Record<string, string | undefined>, key: string, fallback: boolean) {
  const raw = env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/**
 * Nigerian recovery: 30 emails. Email 1 at 30 minutes after abandoning,
 * Email 2 at 24 hours, Email 3 at 48 hours, Emails 4-30 one a day on
 * Days 3-29 at 09:00 Africa/Lagos (scheduleAfter enforces the 09:00
 * Lagos send and never two emails on the same Lagos day).
 */
export const RECOVERY_SEQUENCE = [
  { step: "initial", afterInitialHours: 0 },
  { step: "followup_3h", afterInitialHours: 24 },
  { step: "help_12h", afterInitialHours: 48 },
  { step: "reminder_24h", afterInitialHours: 72 },
  { step: "reminder_48h", afterInitialHours: 96 },
  { step: "reminder_72h", afterInitialHours: 120 },
  { step: "reminder_96h", afterInitialHours: 144 },
  { step: "reminder_120h", afterInitialHours: 168 },
  { step: "reminder_144h", afterInitialHours: 192 },
  { step: "reminder_168h", afterInitialHours: 216 },
  { step: "reminder_192h", afterInitialHours: 240 },
  { step: "reminder_216h", afterInitialHours: 264 },
  { step: "reminder_240h", afterInitialHours: 288 },
  { step: "reminder_264h", afterInitialHours: 312 },
  { step: "reminder_288h", afterInitialHours: 336 },
  { step: "reminder_312h", afterInitialHours: 360 },
  { step: "reminder_336h", afterInitialHours: 384 },
  { step: "reminder_360h", afterInitialHours: 408 },
  { step: "reminder_384h", afterInitialHours: 432 },
  { step: "reminder_408h", afterInitialHours: 456 },
  { step: "reminder_432h", afterInitialHours: 480 },
  { step: "reminder_456h", afterInitialHours: 504 },
  { step: "reminder_480h", afterInitialHours: 528 },
  { step: "reminder_504h", afterInitialHours: 552 },
  { step: "reminder_528h", afterInitialHours: 576 },
  { step: "reminder_552h", afterInitialHours: 600 },
  { step: "reminder_576h", afterInitialHours: 624 },
  { step: "reminder_600h", afterInitialHours: 648 },
  { step: "reminder_624h", afterInitialHours: 672 },
  { step: "reminder_648h", afterInitialHours: 696 },
] as const;

/** The international Bachs cadence is unchanged by the shorter NGN sequence. */
export const USD_RECOVERY_SEQUENCE = [
  { step: "initial", afterInitialHours: 0 },
  { step: "followup_3h", afterInitialHours: 24 },
  { step: "help_12h", afterInitialHours: 48 },
  { step: "reminder_24h", afterInitialHours: 72 },
  { step: "reminder_48h", afterInitialHours: 96 },
  { step: "reminder_72h", afterInitialHours: 144 },
  { step: "reminder_96h", afterInitialHours: 192 },
  { step: "reminder_120h", afterInitialHours: 240 },
  { step: "reminder_144h", afterInitialHours: 288 },
  { step: "reminder_168h", afterInitialHours: 336 },
  { step: "reminder_192h", afterInitialHours: 384 },
  { step: "reminder_216h", afterInitialHours: 432 },
  { step: "reminder_240h", afterInitialHours: 480 },
  { step: "reminder_264h", afterInitialHours: 528 },
  { step: "final_288h", afterInitialHours: 576 },
] as const;

export type RecoverySequenceStep = (typeof RECOVERY_SEQUENCE)[number]["step"];

const LAGOS_OFFSET_MS = HOUR; // Africa/Lagos is UTC+1 all year, no DST.

/**
 * Move a send time into the allowed window (Africa/Lagos). Inside the window:
 * unchanged. Before it: same day at window start. After it: next day at window start.
 */
export function clampToSendWindow(
  ms: number,
  window: { startMinutes: number; endMinutes: number } = { startMinutes: 7 * 60, endMinutes: 22 * 60 },
) {
  const local = ms + LAGOS_OFFSET_MS;
  const dayStart = Math.floor(local / (24 * HOUR)) * 24 * HOUR;
  const minutes = (local - dayStart) / MIN;
  if (minutes >= window.startMinutes && minutes < window.endMinutes) return ms;
  const startToday = dayStart + window.startMinutes * MIN - LAGOS_OFFSET_MS;
  if (minutes < window.startMinutes) return startToday;
  return startToday + 24 * HOUR;
}

export function readRecoveryConfig(
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
): RecoveryConfig {
  return {
    enabled: flag(env, "PAYMENT_RECOVERY_ENABLED", false),
    // Email 1 goes out 30 minutes after the failed payment / abandoned
    // checkout. Env vars can
    // still override both delays in production.
    failedDelayMs: num(env, "PAYMENT_RECOVERY_FIRST_FAILED_DELAY_MINUTES", 30) * MIN,
    abandonedDelayMs: num(env, "PAYMENT_RECOVERY_ABANDONED_DELAY_MINUTES", 30) * MIN,
    sequenceOffsetsMs: RECOVERY_SEQUENCE.map((s) => s.afterInitialHours * HOUR),
    minGapMs: num(env, "PAYMENT_RECOVERY_MIN_GAP_MINUTES", 120) * MIN,
    sendWindow: {
      startMinutes: num(env, "PAYMENT_RECOVERY_WINDOW_START_MINUTES", 7 * 60),
      endMinutes: num(env, "PAYMENT_RECOVERY_WINDOW_END_MINUTES", 22 * 60),
    },
    expireAfterFinalMs: 7 * 24 * HOUR,
    verifyIntervalMs: num(env, "PAYMENT_RECOVERY_VERIFY_INTERVAL_MINUTES", 5) * MIN,
    verifyMaxAgeMs: 7 * 24 * HOUR,
    batchLimit: Math.min(Math.max(num(env, "PAYMENT_RECOVERY_BATCH_LIMIT", 40), 1), 200),
    sendPacingMs: Math.min(num(env, "PAYMENT_RECOVERY_SEND_PACING_MS", 600), 10_000),
    bachsSendingEnabled: flag(env, "BACHS_RECOVERY_SENDING_ENABLED", false),
    bachsSendWindow: {
      startMinutes: num(env, "BACHS_RECOVERY_WINDOW_START_MINUTES", 8 * 60 + 30),
      endMinutes: num(env, "BACHS_RECOVERY_WINDOW_END_MINUTES", 20 * 60),
    },
    bachsDailyCap: Math.min(num(env, "BACHS_RECOVERY_DAILY_CAP", 50), 1000),
  };
}

export function formatNaira(amountKobo: number) {
  const naira = amountKobo / 100;
  return `₦${naira.toLocaleString("en-NG", {
    minimumFractionDigits: Number.isInteger(naira) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function whatsappLink(params: { productTitle: string; amountKobo: number; bankReference?: string | null }) {
  const ref = params.bankReference ? ` My DigitalSkillX order reference is ${params.bankReference}.` : "";
  const text =
    `Hello DigitalSkillX, I tried purchasing ${params.productTitle} for ${formatNaira(params.amountKobo)}, ` +
    `but my payment did not go through.${ref} Please help me complete my purchase.`;
  return `https://wa.me/${RECOVERY_BUSINESS.whatsappIntl}?text=${encodeURIComponent(text)}`;
}
