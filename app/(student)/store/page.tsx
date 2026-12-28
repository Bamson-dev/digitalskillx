import type { Metadata } from "next";
import Link from "next/link";
import { requireStudent } from "@/lib/auth";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { productKey, quotePrice, formatNgn } from "@/lib/funnel/core";
import { loadFunnelCatalog, loadStore, recordFunnelEvent } from "@/lib/funnel/server";
import { logFallback } from "@/lib/funnel/fallback";
import { PlainProductList } from "@/components/funnel/plain-product-list";
import { LaunchCountdown } from "@/components/funnel/funnel-client";
import { CourseMediaImage } from "@/components/marketplace/course-media-image";
import { fallbackSummary, productPagePath } from "@/lib/product-pages";
import { safeSection } from "@/lib/dashboard-errors";

export const metadata: Metadata = { title: "Student Store" };
export const dynamic = "force-dynamic";

/**
 * Student store tab. Launch products first with a real countdown, then
 * best matches for what the student owns, then the rest. New paid
 * products appear automatically. Prices are student prices for students
 * with a paid purchase; everyone else sees the public price.
 */
export default async function StudentStorePage() {
  const profile = await requireStudent();
  const loaded = await safeSection("store", "store", profile.id, async () => {
    await bootstrapRuntimeSecrets();
    const admin = await createAdminClientAsync();
    return { admin, store: await loadStore({ admin, studentId: profile.id }) };
  }, null);
  if (!loaded) {
    logFallback("store", new Error("store load failed, plain list fallback"), { studentId: profile.id });
    const admin = await createAdminClientAsync().catch(() => null);
    const products = admin ? await loadFunnelCatalog(admin).catch(() => []) : [];
    return <PlainProductList products={products} heading="Student store" />;
  }
  const { admin, store } = loaded;

  // Precompute each card inside a guard: one bad product row (null title,
  // bad price, broken image data) must never crash the whole store page.
  const cards = store.products.flatMap((product) => {
    try {
      return [{
        product,
        owned: store.ownedKeys.has(productKey(product)),
        quote: quotePrice(product, { isStudent: store.isStudent }),
        path: productPagePath(product, "store"),
        summary: fallbackSummary(product),
        title: String(product.title ?? "Course"),
      }];
    } catch (error) {
      console.error("[store] skipping bad product", product?.id, error);
      return [];
    }
  });

  for (const product of store.products.slice(0, 12)) {
    if (!store.ownedKeys.has(productKey(product))) {
      void recordFunnelEvent(admin, {
        studentId: profile.id,
        email: profile.email,
        eventType: "shown",
        surface: "store",
        target: { type: product.type, id: product.id, title: product.title },
      });
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <header>
        <h1 className="font-display text-2xl font-bold tracking-tight text-neutral-900 sm:text-3xl">
          Student Store
        </h1>
        <p className="mt-2 text-sm text-neutral-500">
          {store.isStudent
            ? "Your student price is 40% below the public price. New products launch at 50% off for students for the first 72 hours."
            : "Buy your first course and every other product drops to the student price, 40% below the public price."}
        </p>
      </header>

      {store.bundle ? (
        <section className="rounded-xl border-2 border-[#C00000]/60 bg-red-50 p-5">
          <h2 className="font-display text-lg font-bold text-neutral-900">
            Complete your collection
          </h2>
          <p className="mt-1 text-sm text-neutral-700">
            Get all {store.bundle.products.length} products you do not own yet in one payment:{" "}
            {store.bundle.products.map((p) => p.title).join(", ")}.
          </p>
          <p className="mt-3 text-sm text-neutral-700">
            Public total{" "}
            <span className="line-through">{formatNgn(store.bundle.publicTotalNgn)}</span>. Your
            complete collection price is{" "}
            <span className="text-lg font-bold text-[#C00000]">
              {formatNgn(store.bundle.priceNgn)}
            </span>
            .
          </p>
          <Link
            href="/funnel/checkout?bundle=1&surface=bundle"
            className="mt-4 inline-flex h-11 items-center justify-center rounded-lg bg-[#C00000] px-5 text-sm font-bold text-white hover:bg-[#a30000]"
          >
            Get everything for {formatNgn(store.bundle.priceNgn)}
          </Link>
        </section>
      ) : null}

      {cards.length === 0 ? (
        <p className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-6 py-10 text-center text-sm text-neutral-600">
          No paid products are in the store yet.
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {cards.map(({ product, owned, quote, path, summary, title }) => {
            return (
              <li
                key={productKey(product)}
                className="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white"
              >
                <Link
                  href={path}
                  className="relative block h-36 w-full overflow-hidden"
                  aria-label={`See details for ${title}`}
                >
                  <CourseMediaImage
                    src={product.imageUrl}
                    alt={title}
                    title={title}
                    subtitle={summary}
                    aspect="none"
                    sizes="(max-width: 640px) 100vw, 400px"
                    className="absolute inset-0 h-full w-full"
                  />
                </Link>
                <div className="flex flex-1 flex-col gap-2 p-4">
                  <h2 className="font-display text-base font-bold text-neutral-900">
                    <Link href={path} className="hover:underline">
                      {title}
                    </Link>
                  </h2>
                  {summary ? (
                    <p className="line-clamp-3 text-sm text-neutral-700">
                      {summary}
                    </p>
                  ) : null}

                  {quote.isLaunchPrice && quote.launchEndsAt && !owned ? (
                    <p className="text-sm font-semibold text-[#C00000]">
                      <LaunchCountdown endsAt={quote.launchEndsAt} />
                    </p>
                  ) : null}
                  <div className="mt-auto flex items-center justify-between gap-3 pt-2">
                    <p className="text-sm text-neutral-700">
                      {product.fixedPriceNgn ? (
                        <span className="flex flex-col">
                          <span className="text-[15px] text-neutral-500">Worth {formatNgn(product.worthNgn ?? 19999)}</span>
                          <span className="text-base font-bold text-[#C00000]">{formatNgn(4999)}</span>
                          <span className="text-xs">One payment. Yours forever.</span>
                        </span>
                      ) : quote.priceNgn < quote.publicPriceNgn ? (
                        <>
                          <span className="line-through">
                            {formatNgn(quote.publicPriceNgn)}
                          </span>{" "}
                          <span className="text-base font-bold text-[#C00000]">
                            {formatNgn(quote.priceNgn)}
                          </span>
                        </>
                      ) : (
                        <span className="text-base font-bold text-neutral-900">
                          {formatNgn(quote.publicPriceNgn)}
                        </span>
                      )}
                    </p>
                    {owned ? (
                      <span className="inline-flex h-10 items-center rounded-lg bg-green-100 px-4 text-sm font-bold text-green-900">
                        Owned
                      </span>
                    ) : (
                      <span className="flex flex-col items-end gap-1">
                        <Link href={path} className="inline-flex h-11 items-center rounded-lg bg-[#C00000] px-4 text-sm font-bold text-white hover:bg-[#a30000]">Get it now</Link>
                        <Link href={path} className="inline-flex min-h-11 items-center text-sm font-semibold text-[#C00000] underline underline-offset-4 hover:text-[#a30000]">See everything inside</Link>
                      </span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
