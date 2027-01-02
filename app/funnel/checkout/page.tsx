import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { bundlePriceForProducts, productKey, quotePrice, formatNgn } from "@/lib/funnel/core";
import {
  ensureFunnelSetup,
  findProduct,
  isPaidStudent,
  loadFunnelCatalog,
  loadOwnedKeys,
  recordFunnelEvent,
  resolveOffer,
} from "@/lib/funnel/server";
import { FunnelCheckoutForm, LaunchCountdown } from "@/components/funnel/funnel-client";
import { fallbackSummary, productPagePath } from "@/lib/product-pages";
import { logFallback } from "@/lib/funnel/fallback";
import { PlainProductList } from "@/components/funnel/plain-product-list";
import { readImpersonation } from "@/lib/impersonation";
import { headers } from "next/headers";
import { paystackConfigured, publicKey } from "@/lib/paystack";
import { paymentsOffOnStaging } from "@/lib/staging-guard";
import { isStagingServer } from "@/lib/staging-guard-server";
import { usdQuote, defaultCurrencyForCountry } from "@/lib/usd-pricing";
import { grandSlamOffer } from "@/lib/grand-slam-offers";

export const metadata: Metadata = { title: "Checkout" };
export const dynamic = "force-dynamic";

/**
 * Funnel checkout: main product, order bump tick box above the pay
 * button, one payment. Student price only for students with a paid
 * purchase; the public pays the public price.
 */
export default async function FunnelCheckoutPage({
  searchParams,
}: {
  searchParams: { product?: string; bundle?: string; surface?: string; currency?: string };
}) {
  await bootstrapRuntimeSecrets();
  // Staging / empty Paystack keys: checkout shows the staging message and
  // cannot charge (the API enforces the same guard server-side).
  const requestHost =
    headers().get("x-forwarded-host")?.split(",")[0]?.trim() ?? headers().get("host");
  const paymentsOff = paymentsOffOnStaging({
    staging: isStagingServer(requestHost),
    paystackKeysConfigured: Boolean(publicKey()) && (await paystackConfigured()),
  });
  const admin = await createAdminClientAsync();
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Impersonation: price/ownership follow the student, not the admin.
  const imp = user ? await readImpersonation().catch(() => null) : null;
  const studentId = imp && imp.adminId === user!.id ? imp.studentId : user?.id ?? null;
  let email = "";
  let fullName = "";
  if (studentId) {
    const { data: profile } = await admin
      .from("profiles")
      .select("email, full_name")
      .eq("id", studentId)
      .maybeSingle();
    email = profile?.email ?? (studentId === user?.id ? user.email ?? "" : "");
    fullName = profile?.full_name ?? "";
  }

  let catalog: Awaited<ReturnType<typeof loadFunnelCatalog>>;
  let setup: Awaited<ReturnType<typeof ensureFunnelSetup>>;
  let ownedKeys: Set<string>;
  let student: boolean;
  try {
    catalog = await loadFunnelCatalog(admin);
    setup = await ensureFunnelSetup(admin, catalog).catch(() => ({ map: [], catalog }));
    catalog = setup.catalog;
    [ownedKeys, student] = await Promise.all([
      loadOwnedKeys(admin, studentId).catch(() => new Set<string>()),
      isPaidStudent(admin, studentId, catalog).catch(() => false),
    ]);
  } catch (error) {
    logFallback("checkout", error, { product: searchParams.product ?? null });
    const products = await loadFunnelCatalog(admin).catch(() => []);
    return <PlainProductList products={products} heading="Courses and products" />;
  }
  const surface = ["store", "lesson", "completion", "email", "bundle"].includes(
    searchParams.surface ?? "",
  )
    ? searchParams.surface!
    : "checkout";

  if (searchParams.bundle === "1") {
    const unowned = catalog.filter((p) => !ownedKeys.has(productKey(p)));
    if (!student || unowned.length < 2) {
      return (
        <Shell>
          <h1 className="font-display text-2xl font-bold text-neutral-900">
            Complete your collection
          </h1>
          <p className="mt-2 text-sm text-neutral-600">
            {student
              ? "You already own almost everything in the store."
              : "This price is for students who have bought before. Log in with your student account, or buy your first course to unlock student pricing."}
          </p>
          <Link href="/store" className="mt-4 inline-block text-sm font-semibold text-[#C00000]">
            Go to the student store
          </Link>
        </Shell>
      );
    }
    const publicTotal = unowned.reduce((s, p) => s + p.publicPriceNgn, 0);
    const price = bundlePriceForProducts(unowned);
    void recordFunnelEvent(admin, {
      studentId,
      email: email || null,
      eventType: "shown",
      surface: "bundle",
      target: { type: unowned[0].type, id: unowned[0].id, title: "Complete collection" },
    });
    return (
      <Shell>
        <h1 className="font-display text-2xl font-bold text-neutral-900">
          Complete your collection
        </h1>
        <ul className="mt-4 space-y-2 text-sm text-neutral-800">
          {unowned.map((p) => (
            <li key={productKey(p)} className="flex justify-between gap-3">
              <span>{p.title}</span>
              {p.fixedPriceNgn ? <span>{formatNgn(p.publicPriceNgn)}</span> : <span className="line-through">{formatNgn(p.publicPriceNgn)}</span>}
            </li>
          ))}
        </ul>
        <p className="mt-4 text-sm text-neutral-700">
          Public total <span className="line-through">{formatNgn(publicTotal)}</span>. You pay{" "}
          <span className="text-lg font-bold text-[#C00000]">{formatNgn(price)}</span> once, and
          every product above is added to your dashboard.
        </p>
        <div className="mt-6">
          <FunnelCheckoutForm
            productKey={null}
            bundle
            surface="bundle"
            mainTitle="Complete collection"
            mainPriceNgn={price}
            bump={null}
            needsDetails={!studentId}
            initialEmail={email}
            initialName={fullName}
            paymentsOff={paymentsOff}
            defaultCurrency={searchParams.currency==="USD"?"USD":searchParams.currency==="NGN"?"NGN":defaultCurrencyForCountry(headers().get("cf-ipcountry"))}
          />
        </div>
      </Shell>
    );
  }

  const rawProduct = decodeURIComponent(String(searchParams.product ?? "")).trim();
  const [maybeType, ...rest] = rawProduct.split(":");
  const product =
    maybeType === "course" || maybeType === "digital_product"
      ? findProduct(catalog, maybeType, rest.join(":"))
      : catalog.find((p) => p.id === rawProduct) ?? null;
  if (!product) {
    return (
      <Shell>
        <h1 className="font-display text-2xl font-bold text-neutral-900">Product not found</h1>
        <p className="mt-2 text-sm text-neutral-600">
          This product is not available. Browse the store for current products.
        </p>
        <Link href="/store" className="mt-4 inline-block text-sm font-semibold text-[#C00000]">
          Go to the student store
        </Link>
      </Shell>
    );
  }
  if (ownedKeys.has(productKey(product))) {
    return (
      <Shell>
        <h1 className="font-display text-2xl font-bold text-neutral-900">You already own this</h1>
        <p className="mt-2 text-sm text-neutral-600">
          {product.title} is already in your dashboard.
        </p>
        <Link href="/dashboard" className="mt-4 inline-block text-sm font-semibold text-[#C00000]">
          Go to your dashboard
        </Link>
      </Shell>
    );
  }

  const quote = quotePrice(product, { isStudent: student });
  const bump = resolveOffer({
    source: product,
    slot: "bump",
    catalog,
    map: setup.map,
    ownedKeys,
    isStudent: student,
    excludeKeys: new Set([productKey(product)]),
  });
  if (bump) {
    void recordFunnelEvent(admin, {
      studentId,
      email: email || null,
      eventType: "shown",
      surface: "bump",
      source: { type: product.type, id: product.id },
      target: { type: bump.product.type, id: bump.product.id, title: bump.product.title },
    });
  }
  const offer = grandSlamOffer({ product });
  const inside = (offer.key !== "generic"
    ? offer.outcomeBullets
    : [...product.learningOutcomes, ...product.contents]
  )
    .filter((s) => s.trim().length > 3)
    .slice(0, 6);
  const bumpOffer = bump ? grandSlamOffer({ product: bump.product }) : null;
  const bumpBullets = bump && bumpOffer
    ? (bumpOffer.key !== "generic" ? bumpOffer.outcomeBullets : bump.product.learningOutcomes)
        .filter((s) => s.trim().length > 3)
        .slice(0, 3)
    : [];
  const bumpPitch = bump && bumpOffer
    ? bumpOffer.resultLine ?? bumpOffer.cardHeadline ?? fallbackSummary(bump.product)
    : null;
  const saveNgn = quote.publicPriceNgn - quote.priceNgn;

  return (
    <Shell>
      <p className="text-center text-xs font-bold uppercase tracking-widest text-[#C00000]">
        Step 1 of 2: Complete your order
      </p>
      <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-start">
        {product.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={product.imageUrl}
            alt={product.title}
            width={1600}
            height={900}
            className="h-auto w-full rounded-lg object-cover shadow sm:w-52"
          />
        ) : null}
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold leading-tight text-neutral-900">{product.title}</h1>
          {fallbackSummary(product) ? (
            <p className="mt-1 text-sm leading-6 text-neutral-700">{fallbackSummary(product)}</p>
          ) : null}
          <Link
            href={productPagePath(product, surface)}
            className="mt-1 inline-block text-sm font-semibold text-[#C00000] underline"
          >
            See the full details first
          </Link>
        </div>
      </div>
      {inside.length ? (
        <div className="mt-4 rounded-xl bg-neutral-50 p-4">
          <p className="text-sm font-bold text-neutral-900">What you get today</p>
          <ul className="mt-2 space-y-1 text-sm text-neutral-700">
            {inside.map((item) => (
              <li key={item} className="flex gap-2">
                <span className="font-black text-[#14a44d]">✓</span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="mt-4 text-sm text-neutral-700">
        {product.fixedPriceNgn ? (
          <span className="flex flex-col">
            <span className="text-[15px] text-neutral-500">Worth {formatNgn(product.worthNgn ?? 19999)}</span>
            <span className="text-lg font-bold text-[#C00000]">{formatNgn(4999)}</span>
            <span>One payment. Yours forever.</span>
          </span>
        ) : quote.priceNgn < quote.publicPriceNgn ? (
          <>
            Public price <span className="line-through">{formatNgn(quote.publicPriceNgn)}</span>.
            Your {quote.isLaunchPrice ? "launch" : "student"} price is{" "}
            <span className="text-lg font-bold text-[#C00000]">{formatNgn(quote.priceNgn)}</span>.
            {saveNgn > 0 ? <span className="block font-semibold text-[#14a44d]">You save {formatNgn(saveNgn)} today.</span> : null}
          </>
        ) : (
          <>
            Price{" "}
            <span className="text-lg font-bold text-neutral-900">
              {formatNgn(quote.publicPriceNgn)}
            </span>
            .
          </>
        )}
      </p>
      {quote.isLaunchPrice && quote.launchEndsAt ? (
        <p className="mt-1 text-sm font-semibold text-[#C00000]">
          <LaunchCountdown endsAt={quote.launchEndsAt} />
        </p>
      ) : null}
      <div className="mt-6">
        <FunnelCheckoutForm
          productKey={productKey(product)}
          bundle={false}
          surface={surface}
          mainTitle={product.title}
          mainPriceNgn={quote.priceNgn}
          bump={
            bump
              ? {
                  title: bump.product.title,
                  priceNgn: bump.quote.priceNgn,
                  publicPriceNgn: bump.quote.publicPriceNgn,
                  imageUrl: bump.product.imageUrl,
                  pitch: bumpPitch,
                  bullets: bumpBullets,
                  worthNgn: bump.product.worthNgn ?? null,
                }
              : null
          }
          needsDetails={!studentId}
          initialEmail={email}
          initialName={fullName}
          paymentsOff={paymentsOff}
          mainPriceUsd={usdQuote(product, student, quote.isLaunchPrice)}
          bumpPriceUsd={bump ? usdQuote(bump.product, student) : null}
          defaultCurrency={searchParams.currency==="USD"?"USD":searchParams.currency==="NGN"?"NGN":defaultCurrencyForCountry(headers().get("cf-ipcountry"))}
        />
      </div>
      {offer.guarantee ? (
        <div className="mt-5 rounded-xl border border-[#0b1f3f]/20 bg-[#f5f8ff] p-4 text-sm leading-6 text-neutral-800">
          <p className="font-bold text-[#0b1f3f]">{offer.guaranteeTitle ?? "Your guarantee"}</p>
          <p className="mt-1">{offer.guarantee}</p>
        </div>
      ) : null}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-10">
      <div className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm">{children}</div>
    </main>
  );
}
