import type { Metadata } from "next";
import Link from "next/link";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { completePaidCheckout } from "@/lib/guest-checkout";
import { currentSessionOffer, ensureUpsellSession } from "@/lib/funnel/upsell";
import { formatNgn } from "@/lib/funnel/core";
import { UpsellActions } from "@/components/funnel/funnel-client";

export const metadata: Metadata = { title: "Payment confirmed" };
export const dynamic = "force-dynamic";

/**
 * Post-payment page. The payment is verified server-side first. Then at
 * most one upsell is shown, and one downsell if that is declined.
 * Nothing is charged on this page without a tap.
 */
export default async function FunnelAfterPage({
  searchParams,
}: {
  searchParams: { reference?: string; ref?: string; trxref?: string };
}) {
  const reference = searchParams.reference ?? searchParams.ref ?? searchParams.trxref ?? "";
  await bootstrapRuntimeSecrets();
  const admin = await createAdminClientAsync();

  if (!reference) {
    return (
      <Shell>
        <h1 className="font-display text-2xl font-bold text-neutral-900">Payment received</h1>
        <p className="mt-2 text-sm text-neutral-600">
          Check your dashboard for your new access. If it is not there in a few minutes, contact
          support with your payment reference.
        </p>
        <DashboardLink />
      </Shell>
    );
  }

  const result = await completePaidCheckout(reference);
  if (!result.ok) {
    return (
      <Shell>
        <h1 className="font-display text-2xl font-bold text-neutral-900">
          Confirming your payment
        </h1>
        <p className="mt-2 text-sm text-neutral-600">
          Your payment is still being confirmed. Refresh this page in a moment, or check your
          dashboard. Access is granted as soon as payment is verified.
        </p>
        <DashboardLink />
      </Shell>
    );
  }

  const session = await ensureUpsellSession(admin, reference);
  const offer = session ? await currentSessionOffer(admin, session) : null;
  if (!session || !offer) {
    return (
      <Shell>
        <h1 className="font-display text-2xl font-bold text-neutral-900">
          Payment confirmed. You are in.
        </h1>
        <p className="mt-2 text-sm text-neutral-600">
          Your access has been added to your dashboard. Start learning now.
        </p>
        <DashboardLink />
      </Shell>
    );
  }

  const inside = [...offer.product.learningOutcomes, ...offer.product.contents]
    .filter((s) => s.trim().length > 3)
    .slice(0, 8);

  return (
    <Shell>
      <p className="text-sm font-semibold text-green-800">
        Payment confirmed. Your access is ready in your dashboard.
      </p>
      <h1 className="mt-3 font-display text-2xl font-bold text-neutral-900">
        {offer.stage === "downsell"
          ? `Before you go: ${offer.product.title}`
          : `Add ${offer.product.title} at your student price`}
      </h1>
      {offer.product.shortDescription || offer.product.description ? (
        <p className="mt-2 text-sm leading-6 text-neutral-700">
          {(offer.product.shortDescription || offer.product.description).slice(0, 600)}
        </p>
      ) : null}
      {inside.length ? (
        <div className="mt-4 rounded-xl bg-neutral-50 p-4">
          <p className="text-sm font-bold text-neutral-900">What is inside</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-neutral-700">
            {inside.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="mt-4 text-sm text-neutral-700">
        Public price{" "}
        <span className="line-through">{formatNgn(offer.quote.publicPriceNgn)}</span>. Your student
        price is{" "}
        <span className="text-lg font-bold text-[#C00000]">{formatNgn(offer.quote.priceNgn)}</span>.
      </p>
      <div className="mt-6">
        <UpsellActions
          sessionId={session.id}
          priceNgn={offer.quote.priceNgn}
          oneClick={offer.oneClick}
          cardLast4={offer.cardLast4}
        />
      </div>
    </Shell>
  );
}

function DashboardLink() {
  return (
    <Link
      href="/dashboard"
      className="mt-5 inline-flex h-11 items-center justify-center rounded-lg bg-[#C00000] px-5 text-sm font-bold text-white hover:bg-[#a30000]"
    >
      Go to your dashboard
    </Link>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-10">
      <div className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm">{children}</div>
    </main>
  );
}
