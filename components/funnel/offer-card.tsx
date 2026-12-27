import Link from "next/link";
import { formatNgn } from "@/lib/funnel/core";
import { offerSaveNgn, type GrandSlamOffer } from "@/lib/grand-slam-offers";

/**
 * Grand Slam offer card, mobile first.
 * Headline, result line, four outcome bullets, crossed public price,
 * student price and save amount, then See everything inside and
 * Get it now. Not now renders only when onNotNow is passed, which
 * only the welcome card does. Red is used for price only.
 */
export function GrandSlamOfferCard({
  offer,
  priceNgn,
  publicPriceNgn,
  isStudentPrice = true,
  detailsHref,
  checkoutHref,
  eyebrow,
  onNotNow,
}: {
  offer: GrandSlamOffer;
  priceNgn: number;
  publicPriceNgn: number;
  isStudentPrice?: boolean;
  detailsHref: string;
  checkoutHref: string;
  eyebrow?: string;
  onNotNow?: () => void;
}) {
  const save = offerSaveNgn(publicPriceNgn, priceNgn);
  return (
    <section className="w-full rounded-xl border border-neutral-300 bg-white p-5 text-left text-neutral-900">
      {eyebrow ? (
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-neutral-600">
          {eyebrow}
        </p>
      ) : null}
      <h2 className="mt-1 font-display text-xl font-bold leading-snug text-neutral-950">
        {offer.headline}
      </h2>
      {offer.resultLine ? (
        <p className="mt-2 text-sm leading-6 text-neutral-800">{offer.resultLine}</p>
      ) : null}
      <ul className="mt-3 list-disc space-y-1.5 pl-5 text-left text-sm leading-6 text-neutral-800">
        {offer.outcomeBullets.slice(0, 4).map((bullet) => (
          <li key={bullet}>{bullet}</li>
        ))}
      </ul>
      <p className="mt-4 text-sm leading-6 text-neutral-800">
        {save > 0 ? (
          <>
            Public price{" "}
            <span className="line-through">{formatNgn(publicPriceNgn)}</span>.{" "}
            {isStudentPrice ? "Your student price is " : "Your price is "}
            <span className="text-xl font-bold text-[#C00000]">
              {formatNgn(priceNgn)}
            </span>
            . You save{" "}
            <span className="font-bold text-[#C00000]">{formatNgn(save)}</span>.
          </>
        ) : (
          <>
            Price{" "}
            <span className="text-xl font-bold text-[#C00000]">
              {formatNgn(priceNgn)}
            </span>
            . One payment.
          </>
        )}
      </p>
      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <Link
          href={checkoutHref}
          className="inline-flex h-12 w-full items-center justify-center rounded-lg bg-neutral-950 px-5 text-base font-bold text-white hover:bg-neutral-800 sm:w-auto"
        >
          Get it now
        </Link>
        <Link
          href={detailsHref}
          className="inline-flex h-12 w-full items-center justify-center rounded-lg border border-neutral-400 px-5 text-base font-semibold text-neutral-900 hover:border-neutral-700 sm:w-auto"
        >
          See everything inside
        </Link>
      </div>
      {onNotNow ? (
        <button
          type="button"
          onClick={onNotNow}
          className="mt-3 text-sm font-medium text-neutral-700 underline"
        >
          Not now
        </button>
      ) : null}
    </section>
  );
}
