"use client";

import { useEffect } from "react";

/**
 * Browser Meta Pixel for /p sales pages, using the same pixel the
 * checkout Purchase event resolves to (env META_PIXEL_ID through
 * resolveMetaPixelId on the server). Fires PageView and ViewContent
 * only. Purchase still fires only after verified payment, through
 * the existing checkout path. No pixel id configured, no script.
 */
export function MetaPixelView({
  pixelId,
  contentId,
  contentName,
  valueNgn,
}: {
  pixelId: string;
  contentId: string;
  contentName: string;
  valueNgn: number;
}) {
  useEffect(() => {
    if (!/^\d{5,}$/.test(pixelId)) return;
    const w = window as unknown as {
      fbq?: ((...args: unknown[]) => void) & { queue?: unknown[] };
    };
    if (!w.fbq) {
      const fbq = function (...args: unknown[]) {
        (fbq as { queue: unknown[] }).queue.push(args);
      } as ((...args: unknown[]) => void) & { queue: unknown[] };
      fbq.queue = [];
      w.fbq = fbq;
      const script = document.createElement("script");
      script.async = true;
      script.src = "https://connect.facebook.net/en_US/fbevents.js";
      document.head.appendChild(script);
    }
    w.fbq("init", pixelId);
    w.fbq("track", "PageView");
    w.fbq("track", "ViewContent", {
      content_ids: [contentId],
      content_name: contentName,
      content_type: "product",
      value: valueNgn,
      currency: "NGN",
    });
  }, [pixelId, contentId, contentName, valueNgn]);
  return null;
}
