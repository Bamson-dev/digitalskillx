import { createAdminClientAsync } from "@/lib/supabase/admin";
import { lessonTopicTag, productKey } from "@/lib/funnel/core";
import {
  ensureFunnelSetup,
  findProduct,
  isPaidStudent,
  loadFunnelCatalog,
  loadOwnedKeys,
  recordFunnelEvent,
  resolveOffer,
} from "@/lib/funnel/server";
import { LessonGrandSlamCard } from "@/components/funnel/lesson-offer-card";
import { productPagePath } from "@/lib/product-pages";
import { grandSlamOffer } from "@/lib/grand-slam-offers";

/**
 * Slim lesson offer below the video. Max one per lesson, tagged by the
 * lesson topic through the offer map, never for a product already
 * owned, and the close button keeps it closed for that product.
 */
export async function LessonOffer({
  studentId,
  courseId,
  lessonTitle,
}: {
  studentId: string;
  courseId: string;
  lessonTitle: string;
}) {
  try {
    const admin = await createAdminClientAsync();
    let catalog = await loadFunnelCatalog(admin);
    const source = findProduct(catalog, "course", courseId);
    if (!source) return null;
    const setup = await ensureFunnelSetup(admin, catalog);
    catalog = setup.catalog;
    const [ownedKeys, student, dismissals] = await Promise.all([
      loadOwnedKeys(admin, studentId),
      isPaidStudent(admin, studentId, catalog),
      admin
        .from("funnel_lesson_dismissals")
        .select("target_type, target_id")
        .eq("student_id", studentId),
    ]);
    if (!student) return null;
    const dismissed = new Set(
      ((dismissals.data ?? []) as Array<Record<string, string>>).map(
        (d) => `${d.target_type}:${d.target_id}`,
      ),
    );
    const offer = resolveOffer({
      source,
      slot: "lesson",
      catalog,
      map: setup.map,
      ownedKeys,
      isStudent: true,
      topicTag: lessonTopicTag(lessonTitle),
      excludeKeys: dismissed,
    });
    if (!offer) return null;
    void recordFunnelEvent(admin, {
      studentId,
      eventType: "shown",
      surface: "lesson",
      source: { type: source.type, id: source.id },
      target: { type: offer.product.type, id: offer.product.id, title: offer.product.title },
    });
    return (
      <LessonGrandSlamCard
        offer={grandSlamOffer({ product: offer.product })}
        priceNgn={offer.quote.priceNgn}
        publicPriceNgn={offer.quote.publicPriceNgn}
        detailsHref={productPagePath(offer.product, "lesson")}
        checkoutHref={`/funnel/checkout?product=${productKey(offer.product)}&surface=lesson`}
        targetType={offer.product.type}
        targetId={offer.product.id}
        sourceType={source.type}
        sourceId={source.id}
      />
    );
  } catch {
    return null;
  }
}
