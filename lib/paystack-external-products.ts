/** Server-side Paystack Payment Page product catalog — never trust browser input. */

import type { VerifiedTransaction } from "@/lib/paystack";

export type PaystackExternalProduct = {
  key: string;
  title: string;
  titleAliases: readonly string[];
  /** Course granted on payment. Empty only for alert-only products (no enrolment). */
  defaultCourseId: string;
  /**
   * Alert-only product: a verified payment is recorded and the owner is
   * alerted for manual fulfilment. The buyer is NEVER course-enrolled,
   * emailed course access, or tracked as a course Purchase.
   */
  alertOnly?: boolean;
  /**
   * Extra courses granted on top of the primary (defaultCourseId) course — bundle
   * products only. The primary course owns the transaction row, the amount check
   * and the single Meta Purchase event; additional courses are enrolment-only.
   */
  additionalCourseIds?: string[];
  expectedAmountKobo: number;
  expectedAmountNgn: number;
  currency: "NGN";
  /** Empty when the shop slug is unknown; identification then needs title/metadata evidence. */
  paymentPageUrl: string;
  /** Canonical Paystack shop slug (path after /pay/). Empty when unknown. */
  paymentPageSlug: string;
  /** Alternate shop slugs that fulfill the same course. */
  paymentPageSlugAliases: readonly string[];
  successRedirectUrl: string;
  /**
   * When true, a bare charge payload (no slug, no metadata) whose amount matches
   * this product is accepted. Only one product per amount may enable this.
   */
  allowAmountOnlyFallback: boolean;
  /** Meta Pixel / CAPI dataset for this product. Falls back to env META_PIXEL_ID. */
  metaPixelId?: string;
};

export const BUILD_SOFTWARE_WITH_AI_PRODUCT: PaystackExternalProduct = {
  key: "build-software-with-ai",
  title: "Build And Monetize Your Software With AI",
  titleAliases: [
    "Build And Monetize Your Software With AI",
    "Build and monetize app with AI",
    "Build, Launch & Monetize Mobile Apps With AI",
    "Build Software & Mobile Apps With AI",
    "How To Build Software With AI And Get Paid For It",
  ],
  defaultCourseId: "9818cf69-4158-40b5-8926-54a3be38f306",
  // Price confirmed from live config: Paystack page "Build And Monetize Your Software With AI"
  // (slug aiapp) is NGN 49,999 and DigitalSkillX course 9818cf69 is priced NGN 49,999.
  // Slug "ai-app" is a separate NGN 14,999 page ("Build, Launch & Monetize Mobile Apps With AI").
  // A 14,999 payment under that slug fails the amount check and is never enrolled here.
  expectedAmountKobo: 4_999_900,
  expectedAmountNgn: 49_999,
  currency: "NGN",
  // Live Paystack shop link for this product.
  paymentPageUrl: "https://paystack.shop/pay/aiapp",
  paymentPageSlug: "aiapp",
  paymentPageSlugAliases: ["aiapp", "ai-app"],
  successRedirectUrl: "https://aimoneycode.com.ng/access-page-program/",
  allowAmountOnlyFallback: true,
};

export const AI_ADS_AUTOMATION_MASTERCLASS_PRODUCT: PaystackExternalProduct = {
  key: "ai-ads-automation-masterclass",
  title: "AI Ads Automation Masterclass",
  titleAliases: ["AI Ads Automation Masterclass"],
  defaultCourseId: "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb",
  expectedAmountKobo: 1_499_900,
  expectedAmountNgn: 14_999,
  currency: "NGN",
  paymentPageUrl: "https://paystack.shop/pay/ai-ads-masterclass",
  paymentPageSlug: "ai-ads-masterclass",
  paymentPageSlugAliases: ["ai-ads-masterclass"],
  successRedirectUrl: "https://aimoneycode.com.ng/ai-ad/thank-you/",
  // Same price as ai-app. Needs slug, metadata or title evidence. Never amount alone.
  allowAmountOnlyFallback: false,
  metaPixelId: "1043090941844015",
};

export const AI_ADS_MASTERCLASS_PROFIT_KIT_BUNDLE_PRODUCT: PaystackExternalProduct = {
  key: "ai-ads-masterclass-profit-kit",
  title: "AI Ads Automation Masterclass plus AI Ads Profit Kit",
  titleAliases: [
    "AI Ads Automation Masterclass plus AI Ads Profit Kit",
    "AI Ads Automation Masterclass plus the AI Ads Profit Kit",
  ],
  // Bundle: the Masterclass is the primary course (it owns the transaction row and
  // the single Purchase event); the AI Ads Profit Kit course is granted additionally.
  defaultCourseId: "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb",
  additionalCourseIds: ["cfc7540d-abe2-4025-aed5-7b8df65942e0"],
  expectedAmountKobo: 1_999_900,
  expectedAmountNgn: 19_999,
  currency: "NGN",
  paymentPageUrl: "https://paystack.shop/pay/ai-ads-masterclass-profit-kit",
  paymentPageSlug: "ai-ads-masterclass-profit-kit",
  paymentPageSlugAliases: ["ai-ads-masterclass-profit-kit"],
  successRedirectUrl: "https://aimoneycode.com.ng/ai-ad/thank-you/",
  // Same evidence rule as the standalone Masterclass page: slug, metadata or title
  // evidence is required. Never amount alone.
  allowAmountOnlyFallback: false,
  metaPixelId: "1043090941844015",
};

export const AI_AD_AGENCY_PROGRAM_PRODUCT: PaystackExternalProduct = {
  key: "ai-ad-agency-program",
  title: "AI Ad Agency Program",
  titleAliases: ["AI Ad Agency Program"],
  defaultCourseId: "928bbf3f-0e5e-40eb-a1a6-942e6e7b84ea",
  additionalCourseIds: ["dd37c19c-2f01-4be2-b7bb-5723b6188cc7"],
  expectedAmountKobo: 2_999_900,
  expectedAmountNgn: 29_999,
  currency: "NGN",
  paymentPageUrl: "https://paystack.shop/pay/ai-ad-agency-program",
  paymentPageSlug: "ai-ad-agency-program",
  paymentPageSlugAliases: ["ai-ad-agency-program", "ai-ad-agency-program-public"],
  // For this product the field holds the DigitalSkillX course page (it is only
  // ever sent to Meta as the Purchase event_source_url — see
  // lib/purchase-tracking-payload.ts — never used as a buyer redirect).
  successRedirectUrl: "https://www.digitalskillx.com/course/928bbf3f-0e5e-40eb-a1a6-942e6e7b84ea",
  // ₦29,999 is unique in this catalog, but slug, metadata or title evidence is
  // still required. Never amount alone.
  allowAmountOnlyFallback: false,
  metaPixelId: "1043090941844015",
};

/**
 * Same Agency course at the ₦39,999 price the aimoneycode /ai-ad-agency/
 * page still charges. It deliberately shares the Agency title and shop slug
 * with the ₦29,999 entry: identification disambiguates same-course variants
 * by the exact amount paid, and only by that.
 */
export const AI_AD_AGENCY_PROGRAM_39999_PRODUCT: PaystackExternalProduct = {
  key: "ai-ad-agency-program-39999",
  title: "AI Ad Agency Program",
  titleAliases: ["AI Ad Agency Program"],
  defaultCourseId: "928bbf3f-0e5e-40eb-a1a6-942e6e7b84ea",
  additionalCourseIds: ["dd37c19c-2f01-4be2-b7bb-5723b6188cc7"],
  expectedAmountKobo: 3_999_900,
  expectedAmountNgn: 39_999,
  currency: "NGN",
  paymentPageUrl: "https://paystack.shop/pay/ai-ad-agency-program-public",
  paymentPageSlug: "ai-ad-agency-program-public",
  paymentPageSlugAliases: ["ai-ad-agency-program-public", "ai-ad-agency-program"],
  successRedirectUrl: "https://www.digitalskillx.com/course/928bbf3f-0e5e-40eb-a1a6-942e6e7b84ea",
  allowAmountOnlyFallback: false,
  metaPixelId: "1043090941844015",
};

/** Agency student price ₦17,999: same Agency course plus Vault bonus. */
export const AI_AD_AGENCY_PROGRAM_17999_PRODUCT: PaystackExternalProduct = {
  key: "ai-ad-agency-program-17999",
  title: "AI Ad Agency Program",
  titleAliases: ["AI Ad Agency Program"],
  defaultCourseId: "928bbf3f-0e5e-40eb-a1a6-942e6e7b84ea",
  additionalCourseIds: ["dd37c19c-2f01-4be2-b7bb-5723b6188cc7"],
  expectedAmountKobo: 1_799_900,
  expectedAmountNgn: 17_999,
  currency: "NGN",
  paymentPageUrl: "https://paystack.shop/pay/ai-ad-agency-program",
  paymentPageSlug: "ai-ad-agency-program",
  paymentPageSlugAliases: ["ai-ad-agency-program", "ai-ad-agency-program-public"],
  successRedirectUrl: "https://www.digitalskillx.com/course/928bbf3f-0e5e-40eb-a1a6-942e6e7b84ea",
  allowAmountOnlyFallback: false,
  metaPixelId: "1043090941844015",
};

export const DONE_FOR_YOU_VAULT_PRODUCT: PaystackExternalProduct = {
  key: "done-for-you-vault",
  title: "The Done-For-You Sales Vault",
  titleAliases: [
    "The Done-For-You Sales Vault",
    "Done-For-You Sales Vault",
    "Done For You Sales Vault",
  ],
  defaultCourseId: "dd37c19c-2f01-4be2-b7bb-5723b6188cc7",
  expectedAmountKobo: 999_900,
  expectedAmountNgn: 9_999,
  currency: "NGN",
  paymentPageUrl: "https://paystack.shop/pay/done-for-you-vault",
  paymentPageSlug: "done-for-you-vault",
  paymentPageSlugAliases: ["done-for-you-vault"],
  successRedirectUrl: "https://www.digitalskillx.com/course/dd37c19c-2f01-4be2-b7bb-5723b6188cc7",
  // Slug, metadata or title evidence is required. Never amount alone: a bare
  // ₦9,999 payment could belong to another page at the same price.
  allowAmountOnlyFallback: false,
  metaPixelId: "1043090941844015",
};

/**
 * Standalone Profit Kit. The shop slug is unknown, so identification rests
 * on title evidence (the payment page name) plus the exact ₦4,999 amount,
 * or on explicit product_key metadata. The bundle title contains this
 * title; the longest-match rule keeps bundle payments on the bundle.
 */
export const AI_ADS_PROFIT_KIT_PRODUCT: PaystackExternalProduct = {
  key: "ai-ads-profit-kit",
  title: "AI Ads Profit Kit",
  titleAliases: ["AI Ads Profit Kit", "The AI Ads Profit Kit"],
  defaultCourseId: "cfc7540d-abe2-4025-aed5-7b8df65942e0",
  expectedAmountKobo: 499_900,
  expectedAmountNgn: 4_999,
  currency: "NGN",
  paymentPageUrl: "",
  paymentPageSlug: "",
  paymentPageSlugAliases: [],
  successRedirectUrl: "https://www.digitalskillx.com/course/cfc7540d-abe2-4025-aed5-7b8df65942e0",
  // ₦4,999 is unique in catalog; amount-only fallback catches unknown slug pages.
  allowAmountOnlyFallback: true,
  metaPixelId: "1043090941844015",
};

/**
 * Done-For-You Digital Product Business (₦200,000, manual 14-day setup).
 * Alert-only: the payment is recorded as no-enrolment and the owner is
 * alerted to fulfil it by hand. It must never enrol the buyer in a course,
 * send course access, enter payment recovery, or fire a course Purchase.
 */
export const DONE_FOR_YOU_BUSINESS_PRODUCT: PaystackExternalProduct = {
  key: "done-for-you-business",
  title: "Done-For-You Digital Product Business",
  titleAliases: [
    "Done-For-You Digital Product Business",
    "Done For You Digital Product Business",
  ],
  defaultCourseId: "",
  alertOnly: true,
  expectedAmountKobo: 20_000_000,
  expectedAmountNgn: 200_000,
  currency: "NGN",
  paymentPageUrl: "https://paystack.shop/pay/done-for-you-business",
  paymentPageSlug: "done-for-you-business",
  paymentPageSlugAliases: ["done-for-you-business"],
  successRedirectUrl: "",
  allowAmountOnlyFallback: false,
};

export const PAYSTACK_EXTERNAL_PRODUCTS: readonly PaystackExternalProduct[] = [
  BUILD_SOFTWARE_WITH_AI_PRODUCT,
  AI_ADS_AUTOMATION_MASTERCLASS_PRODUCT,
  AI_ADS_MASTERCLASS_PROFIT_KIT_BUNDLE_PRODUCT,
  AI_AD_AGENCY_PROGRAM_PRODUCT,
  AI_AD_AGENCY_PROGRAM_39999_PRODUCT,
  AI_AD_AGENCY_PROGRAM_17999_PRODUCT,
  DONE_FOR_YOU_VAULT_PRODUCT,
  AI_ADS_PROFIT_KIT_PRODUCT,
  DONE_FOR_YOU_BUSINESS_PRODUCT,
];

export type PaystackChargePayload = {
  id?: number | string;
  reference?: string;
  amount?: number;
  currency?: string;
  status?: string;
  metadata?: Record<string, unknown>;
  ip_address?: string;
  customer?: {
    email?: string;
    first_name?: string;
    last_name?: string;
    phone?: string;
  };
  plan?: { name?: string; plan_code?: string } | null;
  authorization?: { channel?: string } | null;
  channel?: string;
  paid_at?: string;
  gateway_response?: string;
  page?: { slug?: string; name?: string } | null;
};

function productSlugs(product: PaystackExternalProduct): string[] {
  const slugs = [product.paymentPageSlug, ...product.paymentPageSlugAliases];
  return [...new Set(slugs.map((s) => s.trim().toLowerCase()).filter(Boolean))];
}

function metadataString(meta: Record<string, unknown> | undefined, key: string): string | null {
  const raw = meta?.[key];
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  return null;
}

/**
 * How strongly one piece of evidence names a product.
 * Tier 3 is an exact identifier (a product key, or a shop slug equal to the page's
 * slug). Tier 2 is a substring inclusion (a slug inside a longer slug or URL, or a
 * title inside a longer title) and carries the length of the matched pattern, so
 * when several products match by inclusion the longest — most specific — pattern
 * wins. Exact evidence never competes on length: two products with exact evidence
 * are a conflict and fail closed.
 */
type EvidenceScore = { tier: 3 | 2; length: number };

function betterScore(a: EvidenceScore | null, b: EvidenceScore | null): EvidenceScore | null {
  if (!a) return b;
  if (!b) return a;
  if (a.tier !== b.tier) return a.tier > b.tier ? a : b;
  return a.length >= b.length ? a : b;
}

function slugEvidenceScore(candidate: string, product: PaystackExternalProduct): EvidenceScore | null {
  let score: EvidenceScore | null = null;
  for (const slug of productSlugs(product)) {
    if (candidate === slug) {
      score = betterScore(score, { tier: 3, length: slug.length });
    } else if (candidate.includes(slug)) {
      score = betterScore(score, { tier: 2, length: slug.length });
    }
  }
  return score;
}

function metadataEvidenceScore(
  meta: Record<string, unknown> | undefined,
  product: PaystackExternalProduct,
): EvidenceScore | null {
  let score: EvidenceScore | null = null;
  const paymentPage =
    metadataString(meta, "payment_page") ??
    metadataString(meta, "payment_page_slug") ??
    metadataString(meta, "page_slug");
  if (paymentPage) {
    score = betterScore(score, slugEvidenceScore(paymentPage.toLowerCase(), product));
  }

  const customFields = meta?.custom_fields;
  if (Array.isArray(customFields)) {
    for (const field of customFields) {
      if (!field || typeof field !== "object") continue;
      const row = field as { variable_name?: string; value?: string };
      const name = String(row.variable_name ?? "").toLowerCase();
      const value = String(row.value ?? "").toLowerCase();
      if (name.includes("product") && value.includes(product.key)) {
        score = betterScore(score, { tier: 2, length: product.key.length });
      }
      for (const slug of productSlugs(product)) {
        if (value.includes(slug)) {
          score = betterScore(score, { tier: 2, length: slug.length });
        }
      }
    }
  }

  return score;
}

function pageSlugFromUrl(value: string): string | null {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (!host.endsWith("paystack.com") && !host.endsWith("paystack.shop")) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const payIndex = parts.findIndex((part) => part.toLowerCase() === "pay");
    if (payIndex >= 0 && parts[payIndex + 1]) {
      return parts[payIndex + 1].toLowerCase();
    }
  } catch {
    return null;
  }
  return null;
}

function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 6 || value == null) return;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    const text = String(value).trim();
    if (text) out.push(text);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      out.push(key);
      collectStrings(nested, out, depth + 1);
    }
  }
}

function paymentPageIdentityScore(
  values: string[],
  product: PaystackExternalProduct,
): EvidenceScore | null {
  let score: EvidenceScore | null = null;
  const slugs = productSlugs(product);
  for (const value of values) {
    const slug = pageSlugFromUrl(value);
    if (slug && slugs.includes(slug)) {
      score = betterScore(score, { tier: 3, length: slug.length });
      continue;
    }
    const lower = value.toLowerCase();
    for (const s of slugs) {
      if (lower.includes(`pay/${s}`)) {
        score = betterScore(score, { tier: 2, length: s.length });
      }
    }
  }
  return score;
}

export function amountAndCurrencyMatchProduct(
  amount: number | undefined,
  currency: string | undefined,
  product: PaystackExternalProduct,
): boolean {
  return (
    amount === product.expectedAmountKobo &&
    String(currency ?? "NGN").toUpperCase() === product.currency
  );
}

function metadataClaimsForeignProduct(
  meta: Record<string, unknown> | undefined,
  product: PaystackExternalProduct,
): boolean {
  const markers = [
    metadataString(meta, "product_key"),
    metadataString(meta, "product"),
    metadataString(meta, "source"),
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.toLowerCase());

  for (const normalized of markers) {
    if (
      normalized === product.key ||
      normalized === "digitalskillx" ||
      normalized === "paystack_payment_page" ||
      normalized.includes("ai-app") ||
      normalized.includes("aiapp") ||
      normalized.includes("build-software")
    ) {
      continue;
    }
    if (
      normalized.includes("leadthur") ||
      normalized.includes("leadrush") ||
      normalized.includes("lead_thur")
    ) {
      return true;
    }
    // Explicit product_key pointing at a different catalog key.
    const explicitKey = metadataString(meta, "product_key")?.toLowerCase();
    if (explicitKey && explicitKey === normalized && explicitKey !== product.key) {
      return true;
    }
  }
  return false;
}

/**
 * Name matching ignores punctuation and spacing, so a new payment page
 * named "Done For You Sales Vault" or "AI Ads Profit Kit!" still clearly
 * names its product. Words themselves must match exactly and in order.
 */
function normalizeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function titleEvidenceScore(values: string[], product: PaystackExternalProduct): EvidenceScore | null {
  let score: EvidenceScore | null = null;
  const title = normalizeName(product.title);
  for (const value of values) {
    const normalizedValue = normalizeName(value);
    if (!normalizedValue) continue;
    if (normalizedValue.includes(title)) {
      score = betterScore(score, { tier: 2, length: title.length });
    }
    for (const alias of product.titleAliases) {
      const normalized = normalizeName(alias);
      if (normalized.length >= 12 && normalizedValue.includes(normalized)) {
        score = betterScore(score, { tier: 2, length: normalized.length });
      }
    }
  }
  return score;
}

type IdentityInput = {
  verified: Pick<VerifiedTransaction, "amount" | "currency" | "metadata" | "status"> & {
    page?: { slug?: string; name?: string } | null;
    plan?: { name?: string; plan_code?: string } | null;
  };
  webhookData?: PaystackChargePayload | null;
};

type ResolvedIdentity = {
  meta: Record<string, unknown>;
  amountMatches: PaystackExternalProduct[];
  namedProducts: PaystackExternalProduct[];
};

function resolveIdentity(input: IdentityInput): ResolvedIdentity | null {
  if (input.verified.status !== "success") return null;

  const amountMatches = PAYSTACK_EXTERNAL_PRODUCTS.filter((product) =>
    amountAndCurrencyMatchProduct(input.verified.amount, input.verified.currency, product),
  );

  const meta = {
    ...(input.webhookData?.metadata ?? {}),
    ...(input.verified.metadata ?? {}),
  } as Record<string, unknown>;

  const evidenceHaystack: string[] = [];
  collectStrings(meta, evidenceHaystack);
  collectStrings(input.webhookData ?? {}, evidenceHaystack);
  collectStrings(
    {
      page: input.verified.page ?? input.webhookData?.page ?? null,
      plan: input.verified.plan ?? input.webhookData?.plan ?? null,
    },
    evidenceHaystack,
  );
  const pageSlug =
    input.webhookData?.page?.slug ??
    input.verified.page?.slug ??
    metadataString(meta, "page_slug") ??
    metadataString(meta, "slug");

  // Resolve every specific identity signal across the WHOLE catalog before considering
  // the amount or weak generic tags. Conflicting signals fail closed. Evidence that names
  // a product whose price was not paid also fails closed, so a payment can never be
  // enrolled in a different product that happens to cost the paid amount.
  // Score every specific identity signal for every catalog product, then keep only
  // the strongest claims. This matters for the bundle: its slug and title CONTAIN the
  // standalone Masterclass slug and title, so plain substring matching would name
  // both products and fail closed on every bundle payment. Exact evidence (tier 3)
  // beats inclusion evidence (tier 2); within tier 2 the longest matched pattern
  // wins. Products tied at the top stay tied, so genuinely conflicting evidence
  // still names more than one product and the caller fails closed.
  const explicitKey = (
    metadataString(meta, "product_key") ?? metadataString(meta, "product")
  )?.toLowerCase();
  const scores = new Map<PaystackExternalProduct, EvidenceScore>();
  for (const product of PAYSTACK_EXTERNAL_PRODUCTS) {
    let score: EvidenceScore | null = null;
    if (explicitKey === product.key) {
      score = betterScore(score, { tier: 3, length: product.key.length });
    }
    if (pageSlug) {
      score = betterScore(score, slugEvidenceScore(pageSlug.toLowerCase(), product));
    }
    score = betterScore(score, paymentPageIdentityScore(evidenceHaystack, product));
    score = betterScore(score, titleEvidenceScore(evidenceHaystack, product));
    score = betterScore(score, metadataEvidenceScore(meta, product));
    if (score) scores.set(product, score);
  }

  let namedProducts: PaystackExternalProduct[] = [];
  if (scores.size > 0) {
    const entries = [...scores.entries()];
    const maxTier = Math.max(...entries.map(([, s]) => s.tier));
    const top = entries.filter(([, s]) => s.tier === maxTier);
    if (maxTier === 3) {
      // Exact identifiers are decisive but never comparative: two different
      // products with exact evidence are a conflict, not a longest-match win.
      namedProducts = top.map(([product]) => product);
    } else {
      const maxLength = Math.max(...top.map(([, s]) => s.length));
      namedProducts = top
        .filter(([, s]) => s.length === maxLength)
        .map(([product]) => product);
    }
  }
  return { meta, amountMatches, namedProducts };
}

/**
 * Identify a Payment Page / shop charge for DigitalSkillX enrollment.
 *
 * Paystack shop webhooks often omit `page.slug` and useful metadata. When the
 * paid amount+currency matches a product that allows the amount fallback (and
 * metadata does not claim a foreign product), accept that product so buyers get
 * access+email. Products that share an amount with another product must carry
 * slug, metadata or title evidence.
 */
export function identifyPaystackExternalProduct(input: IdentityInput): PaystackExternalProduct | null {
  const identity = resolveIdentity(input);
  if (!identity) return null;
  const { meta, amountMatches, namedProducts } = identity;

  // Another brand sharing this Paystack account (LeadThur payments now
  // reach this endpoint directly and are forwarded raw): metadata that
  // claims a foreign product is never ours to enrol, whatever the page
  // name or amount happens to match. LeadThur's signed handoff remains
  // the only path by which a LeadThur-routed sale enrols here.
  if (isForeignPaystackPayment(meta)) return null;

  if (namedProducts.length > 1) {
    // Price variants of ONE course (Agency ₦29,999 / ₦39,999) share a title
    // and slug, so evidence names both. The exact amount paid is then the
    // only difference and safely picks the variant. Evidence naming two
    // different grants is still a conflict and fails closed: the Masterclass
    // and its Profit Kit bundle share a primary course, but the bundle grants
    // an extra course, so exact evidence for each must never resolve by amount.
    const grantedCourseIds = (product: PaystackExternalProduct) =>
      [product.defaultCourseId, ...(product.additionalCourseIds ?? [])].sort().join(",");
    const sameCourse =
      namedProducts[0].defaultCourseId !== "" &&
      namedProducts.every(
        (product) =>
          grantedCourseIds(product) === grantedCourseIds(namedProducts[0]) &&
          Boolean(product.alertOnly) === Boolean(namedProducts[0].alertOnly),
      );
    if (sameCourse) {
      const byAmount = namedProducts.filter((product) => amountMatches.includes(product));
      if (byAmount.length === 1) return byAmount[0];
    }
    return null;
  }
  if (namedProducts.length === 1) {
    return amountMatches.includes(namedProducts[0]) ? namedProducts[0] : null;
  }

  // Preserve the weak generic DigitalSkillX marker for ai-app only, and only
  // when no specific product/page evidence identifies another catalog item.
  const genericProduct = (metadataString(meta, "product_key") ?? metadataString(meta, "product"))?.toLowerCase();
  const customFields = meta.custom_fields;
  const genericCustomField = Array.isArray(customFields) && customFields.some((field) => {
    if (!field || typeof field !== "object") return false;
    const row = field as { variable_name?: string; value?: string };
    return String(row.variable_name ?? "").toLowerCase().includes("product") &&
      String(row.value ?? "").toLowerCase() === "digitalskillx";
  });
  if (genericProduct === "digitalskillx" || genericCustomField) {
    const genericCandidates = amountMatches.filter((product) =>
      product.allowAmountOnlyFallback && !metadataClaimsForeignProduct(meta, product),
    );
    return genericCandidates.length === 1 ? genericCandidates[0] : null;
  }

  // Amount-only fallback for bare Payment Page payloads. Only products that opt in.
  const fallbackCandidates = amountMatches.filter((product) => product.allowAmountOnlyFallback);
  if (fallbackCandidates.length === 1 && !metadataClaimsForeignProduct(meta, fallbackCandidates[0])) {
    return fallbackCandidates[0];
  }

  return null;
}
/**
 * Catalog products whose price was paid when NO product evidence exists at all
 * (no slug, page URL, metadata or title). Such a payment is real money that cannot be
 * mapped to a product from the payload. It is recorded for operator attribution and is
 * never fulfilled from the amount alone. Payments whose evidence names a product (even
 * a product with a different price) return an empty list so they stay unhandled.
 */
export function unattributedAmountCandidates(input: IdentityInput): PaystackExternalProduct[] {
  const identity = resolveIdentity(input);
  if (!identity) return [];
  if (identity.namedProducts.length > 0) return [];
  if (identifyPaystackExternalProduct(input)) return [];
  return identity.amountMatches;
}

/** Brands sharing this Paystack account whose payments are never ours to fulfil or alert on. */
const FOREIGN_MARKERS = [
  "leadthur",
  "leadrush",
  "lead_thur",
  "leadpilot",
  "prospectpilot",
  "wellnessxpress",
];

export function isForeignPaystackPayment(
  meta: Record<string, unknown> | undefined,
): boolean {
  const markers = [
    metadataString(meta, "product_key"),
    metadataString(meta, "product"),
    metadataString(meta, "source"),
    metadataString(meta, "brand"),
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.toLowerCase());
  return markers.some((marker) =>
    FOREIGN_MARKERS.some((foreign) => marker.includes(foreign)),
  );
}

export type UnmatchedPaystackReason =
  | "foreign_product"
  | "conflicting_evidence"
  | "named_product_amount_mismatch"
  | "no_product_evidence"
  | "unknown_amount";

export type UnmatchedPaystackClassification = {
  reason: UnmatchedPaystackReason;
  /** Catalog products whose exact price was paid (amount evidence only). */
  candidateProductKeys: string[];
  /** Catalog products named by slug/title/metadata evidence. */
  namedProductKeys: string[];
  /** Payment page slug/name as reported, for the owner alert. */
  pageSlug: string | null;
  pageName: string | null;
};

/**
 * Classify a verified successful payment that identification could not map
 * to a catalog product, so the caller can record it and alert the owner in
 * the same run instead of dropping it. Returns null when the payment is not
 * a verified success or when it DOES identify (nothing is unmatched then).
 * A new payment page whose name clearly matches one product title at that
 * product's exact price identifies through the normal path and never lands
 * here; anything less clear is classified, recorded and alerted, never
 * enrolled on a guess.
 */
export function classifyUnmatchedPaystackPayment(
  input: IdentityInput,
): UnmatchedPaystackClassification | null {
  const identity = resolveIdentity(input);
  if (!identity) return null;
  if (identifyPaystackExternalProduct(input)) return null;

  const pageSlug =
    input.webhookData?.page?.slug ?? input.verified.page?.slug ?? null;
  const pageName =
    input.webhookData?.page?.name ?? input.verified.page?.name ?? null;
  const base = {
    candidateProductKeys: identity.amountMatches.map((product) => product.key),
    namedProductKeys: identity.namedProducts.map((product) => product.key),
    pageSlug,
    pageName,
  };

  if (isForeignPaystackPayment(identity.meta)) {
    return { ...base, reason: "foreign_product" };
  }
  if (identity.namedProducts.length > 1) {
    return { ...base, reason: "conflicting_evidence" };
  }
  if (identity.namedProducts.length === 1) {
    return { ...base, reason: "named_product_amount_mismatch" };
  }
  if (identity.amountMatches.length > 0) {
    return { ...base, reason: "no_product_evidence" };
  }
  return { ...base, reason: "unknown_amount" };
}

export function configuredExternalCourseId(product: PaystackExternalProduct): string {
  if (product.key === BUILD_SOFTWARE_WITH_AI_PRODUCT.key) {
    const override = process.env.PAYSTACK_AIAPP_COURSE_ID?.trim();
    if (override) return override;
  }
  if (product.key === AI_ADS_AUTOMATION_MASTERCLASS_PRODUCT.key) {
    const override = process.env.PAYSTACK_AIADS_COURSE_ID?.trim();
    if (override) return override;
  }
  return product.defaultCourseId;
}

export function resolveExternalProductByKey(productKey: string): PaystackExternalProduct | null {
  const normalized = productKey.trim().toLowerCase();
  return PAYSTACK_EXTERNAL_PRODUCTS.find((product) => product.key === normalized) ?? null;
}

export type ExternalFulfillmentStatus =
  | "payment_received"
  | "payment_verified"
  | "enrolled"
  | "email_sent"
  | "email_failed"
  | "fulfillment_failed"
  | "awaiting_course_publish"
  | "attribution_required"
  | "unmatched"
  | "no_enrolment";

export type ExternalPaystackData = {
  source: "paystack_payment_page" | "leadthur-paystack-router";
  product_key: string;
  payment_page: string;
  fulfillment_status: ExternalFulfillmentStatus;
  paystack_transaction_id?: string | number | null;
  webhook_event?: string;
  access_email_sent_at?: string | null;
  purchase_tracking_sent_at?: string | null;
  fulfillment_error?: string | null;
  paid_at?: string | null;
  customer_email?: string | null;
  leadthur_event_id?: string | null;
};

export function readExternalPaystackData(paystackData: unknown): ExternalPaystackData | null {
  if (!paystackData || typeof paystackData !== "object") return null;
  const row = paystackData as Partial<ExternalPaystackData>;
  if (row.source !== "paystack_payment_page" && row.source !== "leadthur-paystack-router") return null;
  if (!row.product_key || !row.fulfillment_status) return null;
  return row as ExternalPaystackData;
}
