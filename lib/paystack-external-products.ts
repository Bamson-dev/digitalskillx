/** Server-side Paystack Payment Page product catalog — never trust browser input. */

import type { VerifiedTransaction } from "@/lib/paystack";

export type PaystackExternalProduct = {
  key: string;
  title: string;
  titleAliases: readonly string[];
  defaultCourseId: string;
  expectedAmountKobo: number;
  expectedAmountNgn: number;
  currency: "NGN";
  paymentPageUrl: string;
  /** Canonical Paystack shop slug (path after /pay/). */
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

export const PAYSTACK_EXTERNAL_PRODUCTS: readonly PaystackExternalProduct[] = [
  BUILD_SOFTWARE_WITH_AI_PRODUCT,
  AI_ADS_AUTOMATION_MASTERCLASS_PRODUCT,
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
  return [...new Set(slugs.map((s) => s.toLowerCase()))];
}

function metadataString(meta: Record<string, unknown> | undefined, key: string): string | null {
  const raw = meta?.[key];
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  return null;
}

function metadataMatchesProduct(meta: Record<string, unknown> | undefined, product: PaystackExternalProduct) {
  const productKey = metadataString(meta, "product_key") ?? metadataString(meta, "product");
  if (productKey && productKey.toLowerCase() === product.key) return true;
  const paymentPage =
    metadataString(meta, "payment_page") ??
    metadataString(meta, "payment_page_slug") ??
    metadataString(meta, "page_slug");
  const slugs = productSlugs(product);
  if (paymentPage) {
    const page = paymentPage.toLowerCase();
    if (slugs.some((slug) => page === slug || page.includes(slug))) return true;
  }

  const customFields = meta?.custom_fields;
  if (Array.isArray(customFields)) {
    for (const field of customFields) {
      if (!field || typeof field !== "object") continue;
      const row = field as { variable_name?: string; value?: string };
      const name = String(row.variable_name ?? "").toLowerCase();
      const value = String(row.value ?? "").toLowerCase();
      if (name.includes("product") && value.includes(product.key)) return true;
      if (slugs.some((slug) => value.includes(slug))) return true;
    }
  }

  return false;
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

function hasPaymentPageIdentity(
  values: string[],
  product: PaystackExternalProduct,
): boolean {
  const slugs = productSlugs(product);
  return values.some((value) => {
    const slug = pageSlugFromUrl(value);
    if (slug && slugs.includes(slug)) return true;
    const lower = value.toLowerCase();
    return slugs.some((s) => lower.includes(`pay/${s}`));
  });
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

function titleAliasMatch(values: string[], product: PaystackExternalProduct): boolean {
  const aliases = product.titleAliases.map((a) => a.toLowerCase());
  const title = product.title.toLowerCase();
  return values.some((value) => {
    const lower = value.toLowerCase();
    if (lower.includes(title)) return true;
    return aliases.some((alias) => alias.length >= 12 && lower.includes(alias));
  });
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
  if (amountMatches.length === 0) return null;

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
  const hasSpecificEvidence = (product: PaystackExternalProduct): boolean => {
    const explicitKey = (metadataString(meta, "product_key") ?? metadataString(meta, "product"))?.toLowerCase();
    if (explicitKey === product.key) return true;

    if (pageSlug) {
      const normalized = pageSlug.toLowerCase();
      if (productSlugs(product).some((slug) => normalized === slug || normalized.includes(slug))) return true;
    }

    return (
      hasPaymentPageIdentity(evidenceHaystack, product) ||
      titleAliasMatch(evidenceHaystack, product) ||
      metadataMatchesProduct(meta, product)
    );
  };

  const namedProducts = PAYSTACK_EXTERNAL_PRODUCTS.filter(hasSpecificEvidence);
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

  if (namedProducts.length > 1) return null;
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
  | "attribution_required";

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
