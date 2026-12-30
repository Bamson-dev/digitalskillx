/**
 * Bachs payment-link catalog for the international (USD) funnel.
 *
 * Pure module (no server-only, no env) so identification rules are
 * certified offline. The three links were created in the Bachs dashboard
 * on 2026-12-10 (USD-priced, adaptive pricing ON, customer-pays-fee OFF,
 * so the base totals are exact):
 *
 * - Masterclass $19.99 → AI Ads Automation Masterclass
 * - Bundle $24.98 (Masterclass + AI Ads Profit Kit bump) → both courses
 * - Agency $29.99 → AI Ad Agency Program (post-purchase upsell)
 *
 * IDENTIFICATION IS FAIL-CLOSED: a payment is attributed to a product
 * only by an exact Bachs product id (from `collection.succeeded`
 * `data.product_cart[]` or the checkout-session `products[]`) or an
 * exact payment-link id if one ever appears in a payload (none is
 * documented). Amount alone NEVER identifies a product. If the product
 * ids and a link id disagree, identification fails and the payment is
 * held for a human.
 */

export type BachsExternalProduct = {
  key: "ai_ads_masterclass" | "ai_ads_masterclass_profit_kit" | "ai_ad_agency_program";
  title: string;
  /** Bachs product id (prod_...). */
  productId: string;
  /** Bachs payment-link id (pl_...) and its public URL (recovery CTA). */
  paymentLinkId: string;
  paymentLinkUrl: string;
  /** Primary course granted on fulfilment. */
  courseId: string;
  /** Additional courses granted (bundle bump). Exact ids only. */
  additionalCourseIds: string[];
  /** Expected BASE price in USD minor units (cents). */
  expectedAmountMinor: number;
  currency: "USD";
  metaPixelId: string;
  /** Success page configured on the link; CAPI event_source_url label. */
  successUrl: string;
};

export const BACHS_META_PIXEL_ID = "1043090941844015";

export const BACHS_EXTERNAL_PRODUCTS: BachsExternalProduct[] = [
  {
    key: "ai_ads_masterclass",
    title: "AI Ads Automation Masterclass",
    productId: "prod_83bd1071676b4b2f9484",
    paymentLinkId: "pl_bf594131feb6",
    paymentLinkUrl: "https://checkout.bachs.io/pay/pl_bf594131feb6",
    courseId: "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb",
    additionalCourseIds: [],
    expectedAmountMinor: 1999,
    currency: "USD",
    metaPixelId: BACHS_META_PIXEL_ID,
    successUrl: "https://aimoneycode.com.ng/ai-ad-agency-intl/",
  },
  {
    key: "ai_ads_masterclass_profit_kit",
    title: "AI Ads Automation Masterclass + AI Ads Profit Kit",
    productId: "prod_e6633803cfd246c8889c",
    paymentLinkId: "pl_8aba9ed575a9",
    paymentLinkUrl: "https://checkout.bachs.io/pay/pl_8aba9ed575a9",
    courseId: "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb",
    additionalCourseIds: ["cfc7540d-abe2-4025-aed5-7b8df65942e0"],
    expectedAmountMinor: 2498,
    currency: "USD",
    metaPixelId: BACHS_META_PIXEL_ID,
    successUrl: "https://aimoneycode.com.ng/ai-ad-agency-intl/",
  },
  {
    key: "ai_ad_agency_program",
    title: "AI Ad Agency Program",
    productId: "prod_daba8de31a7e4ce0a3ac",
    paymentLinkId: "pl_4308341caffa",
    paymentLinkUrl: "https://checkout.bachs.io/pay/pl_4308341caffa",
    courseId: "928bbf3f-0e5e-40eb-a1a6-942e6e7b84ea",
    additionalCourseIds: ["dd37c19c-2f01-4be2-b7bb-5723b6188cc7"],
    expectedAmountMinor: 2999,
    currency: "USD",
    metaPixelId: BACHS_META_PIXEL_ID,
    successUrl: "https://www.digitalskillx.com/dashboard",
  },
];

export type BachsIdentification =
  | { product: BachsExternalProduct; matchedBy: "product_id" | "payment_link_id" }
  | {
      product: null;
      reason: "unknown_product" | "conflicting_product_identity" | "no_product_identity";
    };

/**
 * Fail-closed identification from exact ids only. Multiple distinct
 * catalog products in one cart, or a link id pointing at a different
 * product than the cart, is a conflict — held, never guessed.
 */
export function identifyBachsExternalProduct(params: {
  productIds?: string[] | null;
  paymentLinkId?: string | null;
}): BachsIdentification {
  const byProduct = new Map<string, BachsExternalProduct>();
  for (const id of params.productIds ?? []) {
    const found = BACHS_EXTERNAL_PRODUCTS.find((p) => p.productId === id);
    if (found) byProduct.set(found.key, found);
  }
  const byLink = params.paymentLinkId
    ? (BACHS_EXTERNAL_PRODUCTS.find((p) => p.paymentLinkId === params.paymentLinkId) ?? null)
    : null;

  if (byProduct.size > 1) return { product: null, reason: "conflicting_product_identity" };
  const cartProduct = [...byProduct.values()][0] ?? null;
  if (cartProduct && byLink && cartProduct.key !== byLink.key) {
    return { product: null, reason: "conflicting_product_identity" };
  }
  if (cartProduct) return { product: cartProduct, matchedBy: "product_id" };
  if (byLink) return { product: byLink, matchedBy: "payment_link_id" };
  if ((params.productIds?.length ?? 0) > 0 || params.paymentLinkId) {
    return { product: null, reason: "unknown_product" };
  }
  return { product: null, reason: "no_product_identity" };
}

export function bachsExternalProductByKey(
  key: string | null | undefined,
): BachsExternalProduct | null {
  return BACHS_EXTERNAL_PRODUCTS.find((p) => p.key === key) ?? null;
}

/** Catalog product whose primary course matches (native USD tracking). */
export function bachsExternalProductForCourse(
  courseId: string | null | undefined,
): BachsExternalProduct | null {
  if (!courseId) return null;
  return BACHS_EXTERNAL_PRODUCTS.find((p) => p.courseId === courseId) ?? null;
}
