import { createAdminClientAsync } from "@/lib/supabase/admin";
import {
  ensureFunnelSetup,
  findProduct,
  isPaidStudent,
  loadFunnelCatalog,
  loadOwnedKeys,
  recordFunnelEvent,
  resolveOffer,
} from "@/lib/funnel/server";
import { productPagePath } from "@/lib/product-pages";
import { grandSlamOffer } from "@/lib/grand-slam-offers";
import { productKey } from "@/lib/funnel/core";
import { GrandSlamOfferCard } from "@/components/funnel/offer-card";

/**
 * Completion offer on the certificate page. A finished ads course leads
 * to the AI Ad Agency at the student price through the offer map.
 * Grand Slam card copy, no Not now on this surface.
 */
export async function CompletionOffer({
  studentId,
  courseId,
}: {
  studentId: string;
  courseId: string | null;
}) {
  if (!courseId) return null;
  try {
    const admin = await createAdminClientAsync();
    let catalog = await loadFunnelCatalog(admin);
    const source = findProduct(catalog, "course", courseId);
    if (!source) return null;
    const setup = await ensureFunnelSetup(admin, catalog);
    catalog = setup.catalog;
    const [ownedKeys, student] = await Promise.all([
      loadOwnedKeys(admin, studentId),
      isPaidStudent(admin, studentId, catalog),
    ]);
    if (!student) return null;
    const offer = resolveOffer({
      source,
      slot: "completion",
      catalog,
      map: setup.map,
      ownedKeys,
      isStudent: true,
    });
    if (!offer) return null;
    void recordFunnelEvent(admin, {
      studentId,
      eventType: "shown",
      surface: "completion",
      source: { type: source.type, id: source.id },
      target: { type: offer.product.type, id: offer.product.id, title: offer.product.title },
    });
    return (
      <div className="print:hidden">
        <GrandSlamOfferCard
          offer={grandSlamOffer({ product: offer.product })}
          priceNgn={offer.quote.priceNgn}
          publicPriceNgn={offer.quote.publicPriceNgn}
          detailsHref={productPagePath(offer.product, "completion")}
          checkoutHref={`/funnel/checkout?product=${productKey(offer.product)}&surface=completion`}
          eyebrow="Your next step"
        />
      </div>
    );
  } catch {
    return null;
  }
}
