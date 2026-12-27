"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { GrandSlamOfferCard } from "@/components/funnel/offer-card";
import type { GrandSlamOffer } from "@/lib/grand-slam-offers";

/** Lesson offer card. Close keeps it closed for that product. No Not now here. */
export function LessonGrandSlamCard({
  offer,
  priceNgn,
  publicPriceNgn,
  detailsHref,
  checkoutHref,
  targetType,
  targetId,
  sourceType,
  sourceId,
}: {
  offer: GrandSlamOffer;
  priceNgn: number;
  publicPriceNgn: number;
  detailsHref: string;
  checkoutHref: string;
  targetType: string;
  targetId: string;
  sourceType: string;
  sourceId: string;
}) {
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  async function close() {
    setClosed(true);
    try {
      await fetch("/api/funnel/dismiss", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ targetType, targetId, sourceType, sourceId }),
      });
    } catch {
      // The card is already hidden for this view.
    }
  }
  return (
    <div className="relative">
      <GrandSlamOfferCard
        offer={offer}
        priceNgn={priceNgn}
        publicPriceNgn={publicPriceNgn}
        detailsHref={detailsHref}
        checkoutHref={checkoutHref}
        eyebrow="Student offer"
      />
      <button
        type="button"
        onClick={close}
        aria-label="Close this offer"
        className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-200"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
