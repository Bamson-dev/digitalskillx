import type { Metadata } from "next";
import Link from "next/link";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { loadFunnelCatalog } from "@/lib/funnel/server";
import { formatNgn } from "@/lib/funnel/core";
import {
  auditListing,
  LISTING_ISSUE_LABELS,
  productPagePath,
} from "@/lib/product-pages";

export const metadata: Metadata = { title: "Listings Audit" };
export const dynamic = "force-dynamic";

/**
 * Part 3 listings audit. Reads live listing data and shows, per
 * published course and active digital product, what is missing and
 * which fallback now covers it. Prices are never invented here: a
 * missing or inconsistent price is listed under NEEDS YOU for the
 * owner to set in the course or product editor. Nothing on this
 * page writes to the database.
 */
export default async function ListingsAuditPage() {
  await bootstrapRuntimeSecrets();
  const admin = await createAdminClientAsync();
  const catalog = await loadFunnelCatalog(admin, { includeZeroPrice: true });
  const rows = catalog
    .map((product) =>
      auditListing({
        product,
        priceUsd: product.priceUsd,
        genericLessonTitles: product.genericLessonTitles,
        lessonsMissingLength: product.lessonsMissingLength,
      }),
    )
    .sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || b.issues.length - a.issues.length);

  const needsYou = rows.filter((r) => r.needsYou);
  const withIssues = rows.filter((r) => r.issues.length > 0);
  const clean = rows.length - withIssues.length;

  return (
    <div className="space-y-6 text-left">
      <header>
        <h1 className="font-display text-2xl font-bold text-neutral-900">Listings Audit</h1>
        <p className="mt-1 text-sm leading-6 text-neutral-700">
          Every published course and active digital product, checked live. Fallbacks cover
          missing covers and summaries automatically. Only prices need you, and no price is
          ever invented.
        </p>
        <p className="mt-2 text-sm font-semibold text-neutral-900">
          {rows.length} listings. {clean} clean. {withIssues.length} with a fallback or a
          fix to make. {needsYou.length} NEEDS YOU.
        </p>
      </header>

      <section aria-label="Needs you" className="rounded-xl border-2 border-[#C00000] bg-white p-5">
        <h2 className="font-display text-lg font-bold text-neutral-950">NEEDS YOU: prices</h2>
        {needsYou.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-800">
            Nothing. Every active paid listing has a consistent naira price.
          </p>
        ) : (
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-neutral-800">
            {needsYou.map((row) => (
              <li key={row.key}>
                <span className="font-semibold">{row.title}</span> ({row.type}): set the
                price in the editor. Current naira price reads {formatNgn(row.priceNgn)}.
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="All listings" className="overflow-x-auto rounded-xl border border-neutral-200 bg-white">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead>
            <tr className="border-b border-neutral-200 bg-neutral-50 text-neutral-900">
              <th className="px-4 py-3 font-semibold">Listing</th>
              <th className="px-4 py-3 font-semibold">Price</th>
              <th className="px-4 py-3 font-semibold">Issues and fallback</th>
              <th className="px-4 py-3 font-semibold">Sales page</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {rows.map((row) => (
              <tr key={row.key} className="align-top">
                <td className="px-4 py-3">
                  <p className="font-semibold text-neutral-950">{row.title}</p>
                  <p className="text-xs text-neutral-700">{row.type}</p>
                </td>
                <td className="px-4 py-3 text-neutral-800">
                  {row.priceNgn > 0 ? formatNgn(row.priceNgn) : "Free (zero)"}
                </td>
                <td className="px-4 py-3">
                  {row.issues.length === 0 ? (
                    <span className="text-neutral-800">Clean.</span>
                  ) : (
                    <ul className="list-disc space-y-1 pl-5 text-neutral-800">
                      {row.issues.map((issue) => (
                        <li key={issue}>{LISTING_ISSUE_LABELS[issue]}</li>
                      ))}
                    </ul>
                  )}
                </td>
                <td className="px-4 py-3">
                  {row.priceNgn > 0 ? (
                    <Link
                      href={productPagePath({ id: row.id, title: row.title })}
                      className="font-semibold text-[#C00000] underline"
                    >
                      /p/{row.slug}
                    </Link>
                  ) : (
                    <span className="text-neutral-700">Paid products only</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
