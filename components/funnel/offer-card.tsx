import Link from "next/link";
import { Check } from "lucide-react";
import { formatNgn } from "@/lib/funnel/core";
import { offerSaveNgn, type GrandSlamOffer } from "@/lib/grand-slam-offers";

/**
 * Offer card. Lesson variant: STUDENT OFFER label, 20px headline,
 * result line, 3 tick bullets, price row. Both actions go to the
 * sales page (/p/[slug]): Get it now is the main solid #C00000
 * button, See everything inside is a text link under it. Only the
 * sales page buy button goes to checkout.
 * Profit Kit price is fixed for everyone: Worth ₦19,999 grey 15px
 * with no strike-through, ₦4,999 large bold #C00000, then
 * "One payment. Yours forever."
 */
export function GrandSlamOfferCard({
  offer, priceNgn, publicPriceNgn, isStudentPrice = true,
  salesHref, eyebrow, onNotNow, variant = "card",
}: {
  offer: GrandSlamOffer; priceNgn: number; publicPriceNgn: number;
  isStudentPrice?: boolean; salesHref: string;
  eyebrow?: string; onNotNow?: () => void; variant?: "card" | "lesson";
}) {
  const save = offerSaveNgn(publicPriceNgn, priceNgn);
  const profitKit = offer.key === "profit_kit";
  const bullets = offer.outcomeBullets.slice(0, variant === "lesson" ? 3 : 4);
  const headline = variant === "lesson" && profitKit
    ? "Make every naira you spend on ads work harder"
    : (offer.cardHeadline ?? offer.headline);
  const result = variant === "lesson" && profitKit
    ? "6 ready tools that cut wasted ad spend and speed up your ad creation."
    : offer.resultLine;
  return (
    <section className="w-full rounded-xl border border-neutral-300 bg-white p-5 text-left text-neutral-900">
      {variant === "lesson" ? (
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-[#C00000]">STUDENT OFFER</p>
      ) : eyebrow ? (
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-neutral-600">{eyebrow}</p>
      ) : null}
      <h2 className="mt-1 text-xl font-bold leading-snug text-neutral-950">{headline}</h2>
      {result ? <p className="mt-2 text-sm leading-6 text-neutral-800">{result}</p> : null}
      <ul className="mt-3 space-y-1.5 text-left text-sm leading-6 text-neutral-800">
        {bullets.map((bullet) => (
          <li key={bullet} className="flex gap-2">
            <Check className="mt-1 h-4 w-4 shrink-0 text-[#15803D]" aria-hidden />
            <span>{bullet}</span>
          </li>
        ))}
      </ul>
      {profitKit ? (
        <div className="mt-4">
          <p className="text-[15px] text-neutral-500">Worth {formatNgn(19999)}</p>
          <p className="text-2xl font-bold text-[#C00000]">{formatNgn(4999)}</p>
          <p className="text-sm text-neutral-800">One payment. Yours forever.</p>
        </div>
      ) : (
        <p className="mt-4 flex flex-wrap items-baseline gap-x-2 text-sm leading-6 text-neutral-800">
          {save > 0 ? (
            <>
              <span className="text-neutral-500 line-through">{formatNgn(publicPriceNgn)}</span>
              <span className="text-2xl font-bold text-[#C00000]">{formatNgn(priceNgn)}</span>
              <span className="font-bold text-[#15803D]">You save {formatNgn(save)}</span>
              {isStudentPrice ? <span>student price</span> : null}
            </>
          ) : (
            <>
              <span className="text-2xl font-bold text-[#C00000]">{formatNgn(priceNgn)}</span>
              <span>One payment. Yours forever.</span>
            </>
          )}
        </p>
      )}
      <div className="mt-4 flex flex-col items-start gap-1">
        <Link href={salesHref} className="inline-flex h-12 w-full items-center justify-center rounded-lg bg-[#C00000] px-5 text-base font-bold text-white hover:bg-[#a30000] sm:w-auto">
          Get it now
        </Link>
        <Link href={salesHref} className="inline-flex min-h-11 items-center text-base font-semibold text-[#C00000] underline underline-offset-4 hover:text-[#a30000]">
          See everything inside
        </Link>
      </div>
      {onNotNow ? (
        <button type="button" onClick={onNotNow} className="mt-3 text-sm font-medium text-neutral-700 underline">Not now</button>
      ) : null}
    </section>
  );
}
