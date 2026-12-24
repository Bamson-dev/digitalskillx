import Link from "next/link";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { productKey } from "@/lib/funnel/core";
import {
  ensureFunnelSetup,
  findProduct,
  isPaidStudent,
  loadFunnelCatalog,
  loadOwnedKeys,
  recordFunnelEvent,
  resolveOffer,
} from "@/lib/funnel/server";
import { formatNgn } from "@/components/funnel/funnel-client";

/**
 * Completion offer on the certificate page. A finished ads course leads
 * to the AI Ad Agency at the student price through the offer map.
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
    const inside = [...offer.product.learningOutcomes, ...offer.product.contents]
      .filter((s) => s.trim().length > 3)
      .slice(0, 5);
    return (
      <section className="rounded-xl border border-neutral-200 bg-white p-5 print:hidden">
        <h2 className="font-display text-lg font-bold text-neutral-900">
          Your next step: {offer.product.title}
        </h2>
        {offer.product.shortDescription || offer.product.description ? (
          <p className="mt-1 text-sm leading-6 text-neutral-700">
            {(offer.product.shortDescription || offer.product.description).slice(0, 400)}
          </p>
        ) : null}
        {inside.length ? (
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-neutral-700">
            {inside.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : null}
        <p className="mt-3 text-sm text-neutral-700">
          Public price{" "}
          <span className="line-through">{formatNgn(offer.quote.publicPriceNgn)}</span>. Your
          student price is{" "}
          <span className="text-base font-bold text-[#C00000]">
            {formatNgn(offer.quote.priceNgn)}
          </span>
          .
        </p>
        <Link
          href={`/funnel/checkout?product=${productKey(offer.product)}&surface=completion`}
          className="mt-4 inline-flex h-11 items-center justify-center rounded-lg bg-[#C00000] px-5 text-sm font-bold text-white hover:bg-[#a30000]"
        >
          Get it at student price
        </Link>
      </section>
    );
  } catch {
    return null;
  }
}
