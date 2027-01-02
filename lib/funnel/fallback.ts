import type { FunnelProduct } from "@/lib/funnel/core";

/** Log every fallback render so crashes are visible in Coolify logs. */
export function logFallback(page: string, error: unknown, context: Record<string, unknown> = {}) {
  console.error(
    "[fallback]",
    JSON.stringify({
      page,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      ...context,
      at: new Date().toISOString(),
    }),
  );
}

function validImage(url: unknown): string | null {
  if (typeof url !== "string" || !url.trim()) return null;
  // Admin uploads store a same-origin path such as /api/storage/public-assets/...
  const trimmed = url.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Skip + log bad product rows (missing id/title, null/NaN/negative price,
 * bad currency values) so one row can never crash store/sales/checkout.
 * Bad image URLs are nulled, product kept. Zero price kept only for audit.
 */
export function sanitizeProducts(
  products: FunnelProduct[],
  page: string,
  opts: { allowZeroPrice?: boolean } = {},
): FunnelProduct[] {
  const out: FunnelProduct[] = [];
  for (const p of products) {
    const problems: string[] = [];
    if (!p?.id || typeof p.id !== "string") problems.push("missing id");
    if (!p?.title || !String(p.title).trim()) problems.push("missing title");
    if (!Number.isFinite(p?.publicPriceNgn) || p.publicPriceNgn < 0) problems.push("bad price_ngn");
    if (!opts.allowZeroPrice && p?.publicPriceNgn === 0) problems.push("zero price");
    if (p?.priceUsd !== undefined && (!Number.isFinite(p.priceUsd) || p.priceUsd < 0))
      problems.push("bad price_usd");
    if (problems.length) {
      logFallback(page, new Error(`skipping bad product: ${problems.join(", ")}`), {
        productId: p?.id ?? null,
        title: p?.title ?? null,
      });
      continue;
    }
    const imageUrl = validImage(p.imageUrl);
    if (p.imageUrl && !imageUrl)
      logFallback(page, new Error("bad image url nulled"), { productId: p.id });
    out.push({ ...p, title: String(p.title).trim(), imageUrl });
  }
  return out;
}
