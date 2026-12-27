import Link from "next/link";
import { formatNgn, type FunnelProduct } from "@/lib/funnel/core";
import { productPagePath } from "@/lib/product-pages";
import { CourseMediaImage } from "@/components/marketplace/course-media-image";

/** Plain fallback list: name, image, price, button. No funnel features. */
export function PlainProductList({
  products,
  heading = "Courses and products",
  buttonLabel = "See everything inside",
  hrefFor,
}: {
  products: FunnelProduct[];
  heading?: string;
  buttonLabel?: string;
  hrefFor?: (p: FunnelProduct) => string;
}) {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10 text-left text-neutral-900">
      <h1 className="font-display text-2xl font-bold">{heading}</h1>
      <ul className="mt-6 space-y-4">
        {products.map((p) => (
          <li key={`${p.type}:${p.id}`} className="flex gap-4 rounded-xl border border-neutral-200 p-4">
            <div className="relative h-20 w-28 shrink-0 overflow-hidden rounded-lg">
              <CourseMediaImage src={p.imageUrl} alt={p.title} />
            </div>
            <div>
              <p className="font-bold">{p.title}</p>
              <p className="mt-1 text-lg font-bold text-[#C00000]">{formatNgn(p.publicPriceNgn)}</p>
              <Link
                href={hrefFor ? hrefFor(p) : productPagePath(p, "store")}
                className="mt-2 inline-flex h-10 items-center rounded-lg bg-[#C00000] px-4 text-sm font-bold text-white"
              >
                {buttonLabel}
              </Link>
            </div>
          </li>
        ))}
      </ul>
      {products.length === 0 ? (
        <p className="mt-4 text-sm">Nothing to show right now. <Link href="/courses" className="underline">Go to My courses</Link></p>
      ) : null}
    </main>
  );
}
