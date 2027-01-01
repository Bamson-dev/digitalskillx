import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { isMissingRelationError } from "@/lib/schema-guard";
import { siteUrl } from "@/lib/org";
import { productKey, quotePrice, type FunnelProduct } from "@/lib/funnel/core";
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
} from "@/lib/product-pages";
import { readImpersonation } from "@/lib/impersonation";
import { resolveMetaPixelId } from "@/lib/purchase-tracking-payload";
import { runtimeEnv } from "@/lib/runtime-env";
import { MetaPixelView } from "@/components/product-pages/meta-pixel-view";
import { logFallback } from "@/lib/funnel/fallback";
import { PlainProductList } from "@/components/funnel/plain-product-list";
import { GrandSlamPage } from "@/components/sales/grand-slam-page";
import { salesData } from "@/lib/sales-template-data";
import { grandSlamPrice } from "@/lib/real-prices";
import { courseCoverAlt } from "@/lib/course-cover-alt";
import { headers } from "next/headers";
import { usdQuote, usdPublicPrice, defaultCurrencyForCountry } from "@/lib/usd-pricing";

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
      images: product.imageUrl ? [{ url: product.imageUrl, alt: courseCoverAlt(product.title) }] : undefined,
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
  let isAdmin = false;
  if (user && !imp) {
    const { data: profile } = await admin.from("profiles").select("role,is_suspended").eq("id", user.id).maybeSingle();
    isAdmin = profile?.role === "admin" && !profile?.is_suspended;
  }
  const owned = !isAdmin && ownedKeys.has(productKey(product));
  const baseQuote = quotePrice(product, { isStudent: student });
  const copy = buildProductPageCopy({ product, quote: baseQuote, isStudent: student, guarantee });
  const canonical = grandSlamPrice(copy.offer.key, student);
  const quote = canonical ? { ...baseQuote, ...canonical } : baseQuote;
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

  return (<>{pixelId ? <MetaPixelView pixelId={pixelId} contentId={product.id} contentName={product.title} valueNgn={quote.priceNgn} /> : null}<GrandSlamPage data={salesData(copy.offer, product.title, student)} price={quote.priceNgn} publicPrice={quote.publicPriceNgn} priceUsd={usdQuote({publicPriceNgn:quote.publicPriceNgn,priceUsd:product.priceUsd,fixedPriceNgn:product.fixedPriceNgn},student,quote.isLaunchPrice)} publicPriceUsd={usdPublicPrice({publicPriceNgn:quote.publicPriceNgn,priceUsd:product.priceUsd})} defaultCurrency={defaultCurrencyForCountry(headers().get("cf-ipcountry"))} isStudent={student} owned={owned} checkoutHref={checkoutHref} title={product.title} isAdmin={isAdmin} openHref={product.type==="course"?`/courses/${product.id}`:"/dashboard"} imageUrl={product.imageUrl} /></>);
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
