"use client";

import { useState } from "react";
import { GrandSlamOfferCard } from "@/components/funnel/offer-card";
import { grandSlamOffer } from "@/lib/grand-slam-offers";
import type { FunnelProduct } from "@/lib/funnel/core";

/**
 * Welcome offer card. This is the only card with Not now, which
 * hides it for 7 days via a server-side dismissal (the server also
 * restricts it to new students). Copy comes from the structured
 * Grand Slam offer for the product title, so raw module names
 * never show.
 */
export function WelcomeOfferCard({
  title,
  contents,
  price,
  publicPrice,
  salesHref,
  checkoutHref,
  href,
}: {
  title: string;
  contents: string[];
  price: number;
  publicPrice: number;
  salesHref?: string;
  checkoutHref?: string;
  /** Legacy single link, kept for older callers. */
  href?: string;
}) {
  const [hide, setHide] = useState(false);
  if (hide) return null;

  const product: FunnelProduct = {
    type: "course",
    id: "",
    title,
    description: "",
    shortDescription: "",
    imageUrl: null,
    publicPriceNgn: publicPrice,
    createdAt: null,
    categoryName: null,
    tags: [],
    learningOutcomes: [],
    // Contents only feed the generic fallback. Known products use
    // their structured outcome bullets instead of raw module names.
    contents: contents.filter((item) => !/^\s*module\s*\d+/i.test(item)),
    launchedAt: null,
  };
  const offer = grandSlamOffer({ product });
  const detailsHref = salesHref ?? href ?? "#";
  return (
    <GrandSlamOfferCard
      offer={offer}
      priceNgn={price}
      publicPriceNgn={publicPrice}
      detailsHref={detailsHref}
      checkoutHref={checkoutHref ?? detailsHref}
      eyebrow="Welcome offer"
      onNotNow={() => {
        setHide(true);
        void fetch("/api/funnel/welcome-dismiss", {
          method: "POST",
          credentials: "include",
        }).catch(() => {});
      }}
    />
  );
}
