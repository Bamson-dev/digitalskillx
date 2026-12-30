import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { isMissingRelationError } from "@/lib/schema-guard";
import { siteUrl } from "@/lib/org";
import { productKey, quotePrice, type FunnelProduct, formatNgn } from "@/lib/funnel/core";
import {
  isPaidStudent,
  loadFunnelCatalog,
  loadOwnedKeys,
  recordFunnelEvent,
} from "@/lib/funnel/server";
import {
  buildProductPageCopy,
  extractGuarantee,
  fallbackSummary,
  findProductBySlug,
  productSlug,
  type OfferItem,
} from "@/lib/product-pages";
import { offerSaveNgn } from "@/lib/grand-slam-offers";
import { readImpersonation } from "@/lib/impersonation";
import { resolveMetaPixelId } from "@/lib/purchase-tracking-payload";
import { runtimeEnv } from "@/lib/runtime-env";
import { CourseMediaImage } from "@/components/marketplace/course-media-image";
import { LaunchCountdown } from "@/components/funnel/funnel-client";
import { MetaPixelView } from "@/components/product-pages/meta-pixel-view";
import { logFallback } from "@/lib/funnel/fallback";
import { PlainProductList } from "@/components/funnel/plain-product-list";
import { GrandSlamPage } from "@/components/sales/grand-slam-page";
import { salesData } from "@/lib/sales-template-data";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * /p/[slug] serves two things, in this order:
 * 1. An imported landing page with that exact slug, unchanged.
 * 2. The automatic sales page for a published paid product, built
 *    from its real data. Every published paid course and active paid
 *    digital product gets one with no manual setup.
 * Price comes from lib/funnel pricing: student price only for a
 * signed in student with a paid purchase, public price otherwise.
 * The buy button goes to the DigitalSkillX funnel checkout, where
 * the order bump and post purchase upsell already run.
 */

type PageRow = {
  title: string;
  slug: string;
  status: string;
  published_html: string | null;
  published_css: string | null;
};

async function loadPublished(slug: string): Promise<PageRow | null> {
  try {
    const admin = await createAdminClientAsync();
    const { data, error } = await admin
      .from("imported_landing_pages" as never)
      .select("title, slug, status, published_html, published_css")
      .eq("slug", slug)
      .eq("status", "published")
      .maybeSingle();
    if (error) {
      if (isMissingRelationError(error.message)) return null;
      throw new Error(error.message);
    }
    return (data as PageRow | null) ?? null;
  } catch {
    return null;
  }
}

async function loadProduct(slug: string): Promise<FunnelProduct | null> {
  try {
    await bootstrapRuntimeSecrets();
    const admin = await createAdminClientAsync();
    const catalog = await loadFunnelCatalog(admin);
    return findProductBySlug(catalog, slug);
  } catch {
    return null;
  }
}

/** Guarantee that already exists in the data, word for word, or null. */
async function loadGuarantee(product: FunnelProduct): Promise<string | null> {
  let offerGuarantee: string | null = null;
  let sectionGuarantee: string | null = null;
  if (product.type === "course") {
    try {
      const admin = await createAdminClientAsync();
      const { getPublishedSalesPageForCourse } = await import("@/lib/sales-pages/service");
      const published = await getPublishedSalesPageForCourse(
        admin as never,
        product.id,
      );
      offerGuarantee = published?.schema.settings.offer?.guarantee ?? null;
      const section = published?.schema.sections.find((s) => s.type === "guarantee");
      sectionGuarantee =
        section && "body" in section ? (section.body ?? null) : null;
    } catch {
      // No sales page data. Fall through to the description check.
    }
  }
  return extractGuarantee({
    offerGuarantee,
    sectionGuarantee,
    description: product.description,
  });
}

export async function generateMetadata({
  params,
}: {
  params: { slug: string };
}): Promise<Metadata> {
  const page = await loadPublished(params.slug);
  if (page) {
    const canonical = `${siteUrl()}/p/${page.slug}`;
    return {
      title: page.title || page.slug,
      alternates: { canonical },
      robots: { index: true, follow: true },
    };
  }
  const product = await loadProduct(params.slug);
  if (!product) return { title: "Page not found", robots: { index: false, follow: false } };
  const canonical = `${siteUrl()}/p/${productSlug(product)}`;
  const description = fallbackSummary(product) ?? product.title;
  return {
    title: product.title,
    description,
    alternates: { canonical },
    robots: { index: true, follow: true },
    openGraph: {
      type: "website",
      title: product.title,
      description,
      url: canonical,
      siteName: "DigitalSkillX",
      images: product.imageUrl ? [{ url: product.imageUrl, alt: product.title }] : undefined,
    },
  };
}

async function ProductOrImportedPageInner({
  params,
  searchParams,
}: {
  params: { slug: string };
  searchParams: { surface?: string };
}) {
  const page = await loadPublished(params.slug);
  if (page?.published_html) {
    const srcDoc = `<!DOCTYPE html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>${escapeHtml(page.title)}</title><style>${page.published_css ?? ""}</style></head><body>${page.published_html}</body></html>`;
    return (
      <main className="min-h-screen bg-white">
        <iframe
          title={page.title || "Landing page"}
          srcDoc={srcDoc}
          className="h-screen w-full border-0"
          sandbox="allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation"
          referrerPolicy="no-referrer"
        />
      </main>
    );
  }

  await bootstrapRuntimeSecrets();
  const admin = await createAdminClientAsync();
  const catalog = await loadFunnelCatalog(admin).catch(() => [] as FunnelProduct[]);
  const product = findProductBySlug(catalog, params.slug);
  if (!product) notFound();

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const imp = user ? await readImpersonation().catch(() => null) : null;
  const studentId = imp && imp.adminId === user!.id ? imp.studentId : user?.id ?? null;
  const [ownedKeys, student, guarantee] = await Promise.all([
    loadOwnedKeys(admin, studentId),
    isPaidStudent(admin, studentId, catalog),
    loadGuarantee(product),
  ]);
  const owned = ownedKeys.has(productKey(product));
  const quote = quotePrice(product, { isStudent: student });
  const copy = buildProductPageCopy({ product, quote, isStudent: student, guarantee });
  const surface = ["store", "lesson", "completion", "email"].includes(
    searchParams.surface ?? "",
  )
    ? searchParams.surface!
    : "checkout";
  const checkoutHref = `/funnel/checkout?product=${product.type}:${product.id}&surface=${surface}`;
  // Same pixel the checkout Purchase event resolves to.
  const pixelId = resolveMetaPixelId({}, runtimeEnv("META_PIXEL_ID"));

  void recordFunnelEvent(admin, {
    studentId: user?.id ?? null,
    email: user?.email ?? null,
    eventType: "shown",
    surface: surface as "store" | "lesson" | "completion" | "email" | "checkout",
    target: { type: product.type, id: product.id, title: product.title },
  });

  const saveNgn = offerSaveNgn(quote.publicPriceNgn, quote.priceNgn);
  const bonuses =
    copy.offer.key === "agency" &&
    ownedKeys.has("course:dd37c19c-2f01-4be2-b7bb-5723b6188cc7")
      ? copy.bonuses.map((bonus) => ({ ...bonus, detail: "Already in your account." }))
      : copy.bonuses;
  // The only buy route to checkout (with the order bump) is here on
  // the sales page. Cards and emails link to this page instead.
  // Four buy buttons in the page flow, all solid #C00000, plus a
  // sticky phone bar. No client JS for any of them.
  const buyButton = (label: string) =>
    owned ? (
      <Link
        href="/dashboard"
        className="inline-flex h-12 w-full items-center justify-center rounded-lg bg-neutral-950 px-6 text-base font-bold text-white hover:bg-neutral-800 sm:w-auto"
      >
        You own this. Go to your dashboard
      </Link>
    ) : (
      <Link
        href={checkoutHref}
        className="inline-flex h-12 w-full items-center justify-center rounded-lg bg-[#C00000] px-6 text-base font-bold text-white hover:bg-[#a30000] sm:w-auto"
      >
        {label}
      </Link>
    );

  return (<>{pixelId ? <MetaPixelView pixelId={pixelId} contentId={product.id} contentName={product.title} valueNgn={quote.priceNgn} /> : null}<GrandSlamPage data={salesData(copy.offer, product.title)} price={quote.priceNgn} publicPrice={quote.publicPriceNgn} isStudent={student} owned={owned} checkoutHref={checkoutHref} title={product.title} /></>);
  return (
    <main className="min-h-screen bg-white text-left text-neutral-900">
      {pixelId ? (
        <MetaPixelView
          pixelId={pixelId}
          contentId={product.id}
          contentName={product.title}
          valueNgn={quote.priceNgn}
        />
      ) : null}
      <div className="mx-auto w-full max-w-3xl px-4 pb-28 pt-8 sm:py-12">
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-neutral-700">
          DigitalSkillX
        </p>
        <h1 className="mt-3 font-display text-3xl font-bold leading-tight text-neutral-950 sm:text-4xl">
          {copy.headline}
        </h1>
        {copy.sub ? (
          <p className="mt-3 text-base leading-7 text-neutral-800">{copy.sub}</p>
        ) : null}

        <div className="relative mt-6 overflow-hidden rounded-xl border border-neutral-200">
          <CourseMediaImage
            src={product.imageUrl}
            alt={product.title}
            title={product.title}
            subtitle={copy.sub}
            aspect="video"
            sizes="(max-width: 768px) 100vw, 768px"
            placeholderSize="hero"
            priority
          />
        </div>

        <section aria-label="Price" className="mt-6 rounded-xl border border-neutral-200 bg-neutral-50 p-5">
          {product.fixedPriceNgn ? (
            <div>
              <p className="text-[15px] text-neutral-500">Worth {formatNgn(product.worthNgn ?? 19999)}</p>
              <p className="text-2xl font-bold text-[#C00000]">{formatNgn(4999)}</p>
              <p className="text-sm text-neutral-800">One payment. Yours forever.</p>
            </div>
          ) : quote.priceNgn < quote.publicPriceNgn ? (
            <p className="text-base leading-7 text-neutral-800">
              Public price{" "}
              <span className="line-through">{formatNgn(quote.publicPriceNgn)}</span>. Your{" "}
              {quote.isLaunchPrice ? "launch" : "student"} price is{" "}
              <span className="text-2xl font-bold text-[#C00000]">
                {formatNgn(quote.priceNgn)}
              </span>
              . You save{" "}
              <span className="font-bold text-[#C00000]">{formatNgn(saveNgn)}</span>.
            </p>
          ) : (
            <p className="text-base leading-7 text-neutral-800">
              Price{" "}
              <span className="text-2xl font-bold text-[#C00000]">
                {formatNgn(quote.publicPriceNgn)}
              </span>
              . One payment. Pay by card, bank transfer or USSD.
            </p>
          )}
          {quote.isLaunchPrice && quote.launchEndsAt && !owned ? (
            <p className="mt-2 text-sm font-semibold text-neutral-800">
              <LaunchCountdown endsAt={quote.launchEndsAt} />
            </p>
          ) : null}
          <div className="mt-4">{buyButton("Get instant access")}</div>
          {!student && !owned ? (
            <p className="mt-3 text-sm leading-6 text-neutral-700">
              Already a student who has bought before?{" "}
              <Link href="/login" className="font-semibold text-neutral-950 underline">
                Log in
              </Link>{" "}
              and your student price, 40% below the public price, shows here automatically.
            </p>
          ) : null}
        </section>

        {copy.problem.length ? (
          <section aria-label="About this product" className="mt-10">
            <h2 className="font-display text-2xl font-bold text-neutral-950">The problem</h2>
            {copy.problem.map((paragraph) => (
              <p key={paragraph.slice(0, 60)} className="mt-3 text-base leading-7 text-neutral-800">
                {paragraph}
              </p>
            ))}
          </section>
        ) : null}

        {copy.offer.why ? (<section className="mt-10"><h2 className="font-display text-2xl font-bold text-neutral-950">Why it keeps happening</h2><p className="mt-3 text-base leading-7 text-neutral-800">{copy.offer.why}</p></section>) : null}
        {copy.outcomeBullets.length ? (
          <section aria-label="What changes for you" className="mt-10">
            <h2 className="font-display text-2xl font-bold text-neutral-950">What changes for you</h2>
            <ul className="mt-4 list-disc space-y-2 pl-5 text-left text-base leading-7 text-neutral-800">
              {copy.outcomeBullets.slice(0, 4).map((bullet) => (
                <li key={bullet}>{bullet}</li>
              ))}
            </ul>
          </section>
        ) : null}
        {copy.offer.solution ? (<section className="mt-10"><h2 className="font-display text-2xl font-bold text-neutral-950">The solution</h2><p className="mt-3 text-base leading-7 text-neutral-800">{copy.offer.solution}</p></section>) : null}
        {copy.inside.length ? (
          <section aria-label="What is inside" className="mt-10">
            <h2 className="font-display text-2xl font-bold text-neutral-950">
              What is inside
            </h2>
            {copy.insideCountLabel ? (
              <p className="mt-2 text-sm font-semibold text-neutral-700">
                {copy.insideCountLabel}
              </p>
            ) : null}
            <OfferItemList items={copy.insideItems} />
            {bonuses.length ? (
              <>
                <h3 className="mt-8 font-display text-xl font-bold text-neutral-950">
                  Bonuses included
                </h3>
                <OfferItemList items={bonuses} />
              </>
            ) : null}
            {copy.totalValueNgn ? (
              <p className="mt-6 border-t border-neutral-200 pt-4 text-base text-neutral-800">
                Total value{" "}
                <span className="font-bold text-neutral-950">
                  {formatNgn(copy.totalValueNgn)}
                </span>
                . Your price is{" "}
                <span className="text-xl font-bold text-[#C00000]">
                  {formatNgn(quote.priceNgn)}
                </span>
                .
              </p>
            ) : null}
          </section>
        ) : null}

        <div className="mt-6">{buyButton("Get it now")}</div>
        <section aria-label="Time and effort" className="mt-10">
          <h2 className="font-display text-2xl font-bold text-neutral-950">Time and effort</h2>
          {copy.insideCountLabel ? (
            <p className="mt-3 text-base leading-7 text-neutral-800">
              {copy.insideCountLabel}, ready in your dashboard the moment your payment is confirmed. Work through it at your own pace. There is no deadline and your access does not expire.
            </p>
          ) : (
            <p className="mt-3 text-base leading-7 text-neutral-800">
              Ready in your dashboard the moment your payment is confirmed. Work through it at your own pace. There is no deadline and your access does not expire.
            </p>
          )}
          {copy.offer.steps?.length ? (
            <ol className="mt-4 list-decimal space-y-2 pl-5 text-base leading-7 text-neutral-800">
              {copy.offer.steps.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ol>
          ) : null}
        </section>
        {copy.whoFor.length ? (
          <section aria-label="Who this is for" className="mt-10">
            <h2 className="font-display text-2xl font-bold text-neutral-950">
              Who this is for
            </h2>
            <ul className="mt-4 list-disc space-y-2 pl-5 text-left text-base leading-7 text-neutral-800">
              {copy.whoFor.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        ) : null}

        {copy.whoNotFor.length ? (
          <section aria-label="Who this is not for" className="mt-10">
            <h2 className="font-display text-2xl font-bold text-neutral-950">
              This is not for you if
            </h2>
            <ul className="mt-4 list-disc space-y-2 pl-5 text-left text-base leading-7 text-neutral-800">
              {copy.whoNotFor.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        ) : null}

        {copy.guarantee ? (
          <section
            aria-label="Guarantee"
            className="mt-10 rounded-xl border border-neutral-300 bg-white p-5"
          >
            <h2 className="font-display text-xl font-bold text-neutral-950">
              {copy.guaranteeTitle ?? "Guarantee"}
            </h2>
            <p className="mt-2 text-base leading-7 text-neutral-800">{copy.guarantee}</p>
          </section>
        ) : null}

        <section aria-label="What you get" className="mt-10 rounded-xl border border-neutral-200 bg-neutral-50 p-5">
          <h2 className="font-display text-2xl font-bold text-neutral-950">What you get</h2>
          <ul className="mt-4 list-disc space-y-2 pl-5 text-left text-base leading-7 text-neutral-800">
            {copy.inside.slice(0, 6).map((item) => (
              <li key={item}>{item}</li>
            ))}
            {bonuses.map((bonus) => (
              <li key={bonus.name}>Bonus: {bonus.name}</li>
            ))}
          </ul>
          <p className="mt-4 text-base leading-7 text-neutral-800">
            {product.title}:{" "}
            <span className="text-xl font-bold text-[#C00000]">{formatNgn(quote.priceNgn)}</span>
            {quote.priceNgn < quote.publicPriceNgn ? (
              <>
                {" "}
                <span className="line-through">{formatNgn(quote.publicPriceNgn)}</span>
                {". You save "}
                <span className="font-bold text-[#C00000]">{formatNgn(saveNgn)}</span>
              </>
            ) : null}
            . One payment. Yours forever.
          </p>
          <div className="mt-4">{buyButton("Get it now")}</div>
        </section>

        <section aria-label="Questions" className="mt-10">
          <h2 className="font-display text-2xl font-bold text-neutral-950">
            Questions, answered plainly
          </h2>
          <div className="mt-4 divide-y divide-neutral-200 border-y border-neutral-200">
            {copy.faqs.map((faq) => (
              <details key={faq.question} className="py-4">
                <summary className="cursor-pointer text-base font-semibold text-neutral-950">
                  {faq.question}
                </summary>
                <p className="mt-2 text-base leading-7 text-neutral-800">{faq.answer}</p>
              </details>
            ))}
          </div>
        </section>

        <section aria-label="Buy" className="mt-10 rounded-xl border border-neutral-200 bg-neutral-50 p-5">
          <p className="text-base leading-7 text-neutral-800">
            {product.title}:{" "}
            <span className="text-xl font-bold text-[#C00000]">
              {formatNgn(quote.priceNgn)}
            </span>
            {quote.priceNgn < quote.publicPriceNgn ? (
              <>
                {" "}
                <span className="line-through">{formatNgn(quote.publicPriceNgn)}</span>
                {". You save "}
                <span className="font-bold text-[#C00000]">{formatNgn(saveNgn)}</span>
              </>
            ) : null}
          </p>
          <div className="mt-4">{buyButton("Get it now")}</div>
          <p className="mt-3 text-sm leading-6 text-neutral-700">
            One payment. Yours forever. Opens in your dashboard the moment you pay.
          </p>
        </section>
        {copy.offer.ps ? (
          <p className="mt-6 text-base leading-7 text-neutral-800">
            <strong>P.S.</strong> {copy.offer.ps}
          </p>
        ) : null}
      </div>
      {!owned ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-neutral-200 bg-white px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:hidden">
          <div className="flex items-center gap-3">
            <p className="shrink-0 text-base font-bold text-[#C00000]">{formatNgn(quote.priceNgn)}</p>
            <Link
              href={checkoutHref}
              className="inline-flex h-12 flex-1 items-center justify-center rounded-lg bg-[#C00000] px-5 text-base font-bold text-white hover:bg-[#a30000]"
            >
              Get it now
            </Link>
          </div>
        </div>
      ) : null}
    </main>
  );
}

function OfferItemList({ items }: { items: OfferItem[] }) {
  return (
    <ul className="mt-4 space-y-3 text-left">
      {items.map((item) => (
        <li
          key={item.name}
          className="flex flex-col gap-1 border-b border-neutral-100 pb-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
        >
          <span className="text-base leading-7 text-neutral-800">
            <span className="font-semibold text-neutral-950">{item.name}</span>
            {item.detail ? <span className="block text-sm leading-6">{item.detail}</span> : null}
          </span>
          {item.valueNgn || item.valueLabel ? (
            <span className="shrink-0 text-sm font-semibold text-neutral-800">
              {item.valueNgn ? (
                <span className={item.valueLabel ? "line-through" : undefined}>
                  {formatNgn(item.valueNgn)}
                </span>
              ) : null}
              {item.valueLabel ? <span> {item.valueLabel}</span> : null}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function escapeHtml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export default async function ProductOrImportedPage(props: {
  params: { slug: string };
  searchParams: { surface?: string };
}) {
  try {
    return await ProductOrImportedPageInner(props);
  } catch (error) {
    if ((error as { digest?: string })?.digest?.startsWith("NEXT_NOT_FOUND")) throw error;
    logFallback("p/[slug]", error, { slug: props.params.slug });
    const admin = await createAdminClientAsync().catch(() => null);
    const catalog = admin ? await loadFunnelCatalog(admin).catch(() => [] as FunnelProduct[]) : [];
    const product = findProductBySlug(catalog, props.params.slug);
    return (
      <PlainProductList
        products={product ? [product] : catalog}
        heading={product ? product.title : "Courses and products"}
      />
    );
  }
}
