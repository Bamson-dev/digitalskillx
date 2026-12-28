/**
 * Zero-price ("Free") course decision, applied generally.
 *
 * A course whose listed prices are both zero (e.g. the published
 * "How To Target Buyers With Money Using Facebook Ads" /
 * "How To Target Buyers Online In 2026" row) is labelled "Free",
 * stays published and accessible to enrolled students, and is
 * excluded from every selling surface: the student store, funnel
 * offers (bump/upsell/downsell/lesson/completion), the complete
 * collection bundle, recommendations and student/launch price
 * logic. It is never discounted, bundled or charged for.
 *
 * A product with a fixed selling price is sellable even if its
 * public price field is zero, so funnel checks honour fixedPriceNgn.
 */

export const FREE_COURSE_LABEL = "Free";

export type ZeroPriceCheckable = {
  price_ngn?: number | null;
  price_usd?: number | null;
};

/** True only when both listed currencies are zero (matches catalog "Free"). */
export function isZeroPriceCourse(course: ZeroPriceCheckable): boolean {
  return Number(course.price_ngn ?? 0) <= 0 && Number(course.price_usd ?? 0) <= 0;
}

/** "Free" for a zero-price course, otherwise null (show the real price). */
export function freeCourseLabel(course: ZeroPriceCheckable): string | null {
  return isZeroPriceCourse(course) ? FREE_COURSE_LABEL : null;
}

export type SellableCheckable = {
  publicPriceNgn: number;
  fixedPriceNgn?: number;
};

/** True when a funnel product may be sold/offered at all. */
export function isSellableProduct(product: SellableCheckable): boolean {
  if (product.fixedPriceNgn && product.fixedPriceNgn > 0) return true;
  return Number(product.publicPriceNgn ?? 0) > 0;
}

/** Drop zero-price products from a selling surface (store/offers/bundle). */
export function filterSellableProducts<T extends SellableCheckable>(products: T[]): T[] {
  return products.filter((p) => isSellableProduct(p));
}
