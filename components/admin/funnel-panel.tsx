"use client";

import { useCallback, useEffect, useState } from "react";

type Product = {
  type: string;
  id: string;
  title: string;
  publicPriceNgn: number;
  studentPriceNgn: number;
  launchedAt: string | null;
  launchLive: boolean;
};
type MapRow = {
  sourceType: string;
  sourceId: string;
  slot: string;
  topicTag: string;
  targetType: string;
  targetId: string;
  isAuto: boolean;
  isActive: boolean;
};
type Stats = {
  bySurface: Array<{
    surface: string;
    shown: number;
    purchases: number;
    revenueNgn: number;
    conversionPct: number | null;
  }>;
  totalRevenueNgn: number;
  totalPurchases: number;
  buyingStudents: number;
  avgRevenuePerStudentNgn: number;
  topProducts: Array<{ title: string; purchases: number; revenueNgn: number }>;
};

const SLOTS = ["bump", "upsell", "downsell", "lesson", "completion"] as const;
const fmt = (n: number) => `₦${Math.round(n).toLocaleString("en-NG")}`;
const keyOf = (p: { type: string; id: string }) => `${p.type}:${p.id}`;

export function FunnelPanel() {
  const [products, setProducts] = useState<Product[]>([]);
  const [map, setMap] = useState<MapRow[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [oneClick, setOneClick] = useState(false);
  const [testMode, setTestMode] = useState(false);
  const [testModePassed, setTestModePassed] = useState(false);
  const [savedAuth, setSavedAuth] = useState<{ reusable: number; total: number } | null>(null);
  const [tablesReady, setTablesReady] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/funnel", { credentials: "include" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to load funnel.");
      setProducts(json.products ?? []);
      setMap(json.map ?? []);
      setStats(json.stats ?? null);
      setOneClick(Boolean(json.settings?.oneClickEnabled));
      setTestMode(Boolean(json.settings?.paystackTestMode));
      setTestModePassed(Boolean(json.settings?.oneClickTestModePassed));
      setSavedAuth(json.settings?.savedAuthorizations ?? null);
      setTablesReady(json.settings?.tablesReady !== false);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load funnel.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function post(body: Record<string, unknown>, message: string) {
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/admin/funnel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Save failed.");
      setNotice(message);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    }
  }

  function mapRow(source: Product, slot: string): MapRow | undefined {
    return map.find(
      (m) =>
        m.sourceType === source.type &&
        m.sourceId === source.id &&
        m.slot === slot &&
        m.topicTag === "",
    );
  }

  if (loading) return <p className="text-sm text-neutral-500">Loading funnel...</p>;

  return (
    <div className="space-y-8">
      {error ? (
        <p className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-lg border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-900">
          {notice}
        </p>
      ) : null}
      {!tablesReady ? (
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Funnel tables are not in the database yet. Run migration
          0073_student_sales_funnel.sql (npm run db:migrate) to switch the funnel on.
        </p>
      ) : null}

      <section className="rounded-xl border border-neutral-200 bg-white p-5">
        <h2 className="font-display text-lg font-bold text-neutral-900">Funnel sales</h2>
        {stats ? (
          <>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Funnel revenue" value={fmt(stats.totalRevenueNgn)} />
              <Stat label="Funnel purchases" value={String(stats.totalPurchases)} />
              <Stat label="Buying students" value={String(stats.buyingStudents)} />
              <Stat label="Avg revenue / student" value={fmt(stats.avgRevenuePerStudentNgn)} />
            </div>
            <div className="mt-5 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-neutral-200 text-neutral-500">
                    <th className="py-2 pr-3 font-semibold">Type</th>
                    <th className="py-2 pr-3 font-semibold">Shown</th>
                    <th className="py-2 pr-3 font-semibold">Purchases</th>
                    <th className="py-2 pr-3 font-semibold">Conversion</th>
                    <th className="py-2 font-semibold">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.bySurface.map((row) => (
                    <tr key={row.surface} className="border-b border-neutral-100">
                      <td className="py-2 pr-3 capitalize">{row.surface}</td>
                      <td className="py-2 pr-3">{row.shown}</td>
                      <td className="py-2 pr-3">{row.purchases}</td>
                      <td className="py-2 pr-3">
                        {row.conversionPct === null ? "No views yet" : `${row.conversionPct}%`}
                      </td>
                      <td className="py-2 font-semibold">{fmt(row.revenueNgn)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h3 className="mt-5 text-sm font-bold text-neutral-900">Top 5 products</h3>
            {stats.topProducts.length ? (
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-neutral-700">
                {stats.topProducts.map((p) => (
                  <li key={p.title}>
                    {p.title}: {p.purchases} purchases, {fmt(p.revenueNgn)}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-2 text-sm text-neutral-500">No funnel purchases yet.</p>
            )}
          </>
        ) : null}
      </section>

      <section className="rounded-xl border border-neutral-200 bg-white p-5">
        <h2 className="font-display text-lg font-bold text-neutral-900">
          One-click upsell charging
        </h2>
        <p className="mt-1 text-sm text-neutral-600">
          When ON, a student who paid by card can add the upsell with one tap on the saved card.
          When OFF, every upsell goes through a prefilled Paystack checkout (card, bank transfer
          or USSD). Nothing is ever charged without the student tapping Yes.
          {testMode ? " Paystack is currently in test mode." : " Paystack is not in test mode."}
          {testModePassed
            ? " A Paystack test-mode charge has passed, so one-click can be switched on here."
            : " One-click cannot be switched ON until a Paystack test-mode charge has passed and FUNNEL_ONE_CLICK_TEST_MODE_PASSED=true is set in the server environment."}
        </p>
        <p className="mt-1 text-sm text-neutral-600">
          Saved card authorizations:{" "}
          {savedAuth
            ? `${savedAuth.reusable} reusable of ${savedAuth.total} saved`
            : "count unavailable"}
          . Counts only; card authorization codes are never shown.
        </p>
        <button
          type="button"
          disabled={!oneClick && !testModePassed}
          onClick={() =>
            post(
              { action: "set_one_click", oneClickEnabled: !oneClick },
              `One-click charging is now ${oneClick ? "OFF" : "ON"}.`,
            )
          }
          className={`mt-4 inline-flex h-11 items-center rounded-lg px-5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50 ${
            oneClick ? "bg-green-700" : "bg-neutral-700"
          }`}
        >
          One-click is {oneClick ? "ON" : "OFF"}. Tap to turn {oneClick ? "OFF" : "ON"}.
        </button>
      </section>

      <section className="rounded-xl border border-neutral-200 bg-white p-5">
        <h2 className="font-display text-lg font-bold text-neutral-900">Offer map</h2>
        <p className="mt-1 text-sm text-neutral-600">
          For each paid product: the order bump, post-payment upsell, downsell, lesson offer and
          completion offer. Rows marked Auto were filled in by the funnel logic. Change any row
          and it becomes yours. Owned products are never offered; the next best product is shown
          instead. New paid products get a map and a 72-hour launch price automatically.
        </p>
        <div className="mt-4 space-y-6">
          {products.map((source) => (
            <div key={keyOf(source)} className="border-t border-neutral-100 pt-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-semibold text-neutral-900">{source.title}</h3>
                <p className="text-sm text-neutral-500">
                  Public {fmt(source.publicPriceNgn)} · Student {fmt(source.studentPriceNgn)}
                  {source.launchLive ? " · Launch price live" : ""}
                </p>
              </div>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {SLOTS.map((slot) => {
                  const row = mapRow(source, slot);
                  const value = row ? `${row.targetType}:${row.targetId}` : "";
                  return (
                    <label key={slot} className="block text-sm">
                      <span className="font-semibold capitalize text-neutral-800">
                        {slot}
                        {row ? (
                          <span className="ml-2 text-xs font-normal text-neutral-500">
                            {row.isAuto ? "Auto" : "Set by you"}
                          </span>
                        ) : null}
                      </span>
                      <select
                        value={value}
                        onChange={(e) => {
                          const [targetType, targetId] = e.target.value.split(":");
                          if (!targetType || !targetId) return;
                          void post(
                            {
                              action: "save_map",
                              sourceType: source.type,
                              sourceId: source.id,
                              slot,
                              topicTag: "",
                              targetType,
                              targetId,
                            },
                            `${source.title} ${slot} offer updated.`,
                          );
                        }}
                        className="mt-1 h-11 w-full rounded-lg border border-neutral-300 px-2 text-sm"
                      >
                        <option value="">No offer</option>
                        {products
                          .filter((p) => keyOf(p) !== keyOf(source))
                          .map((p) => (
                            <option key={keyOf(p)} value={keyOf(p)}>
                              {p.title} ({fmt(p.studentPriceNgn)} student)
                            </option>
                          ))}
                      </select>
                    </label>
                  );
                })}
                <div className="text-sm">
                  <span className="font-semibold text-neutral-800">Launch price</span>
                  <button
                    type="button"
                    onClick={() =>
                      post(
                        source.launchLive
                          ? { action: "end_launch", productType: source.type, productId: source.id }
                          : { action: "start_launch", productType: source.type, productId: source.id },
                        source.launchLive
                          ? `Launch ended for ${source.title}.`
                          : `Launch started for ${source.title}. Students get 50% off for 72 hours.`,
                      )
                    }
                    className="mt-1 flex h-11 w-full items-center justify-center rounded-lg border border-neutral-300 px-3 text-sm font-semibold text-neutral-800 hover:border-neutral-500"
                  >
                    {source.launchLive ? "End launch now" : "Start 72-hour launch"}
                  </button>
                </div>
              </div>
            </div>
          ))}
          {products.length === 0 ? (
            <p className="text-sm text-neutral-500">No paid products yet.</p>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-neutral-50 p-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{label}</p>
      <p className="mt-1 text-lg font-bold text-neutral-900">{value}</p>
    </div>
  );
}
