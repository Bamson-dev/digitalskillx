#!/usr/bin/env node
/** Deploy-blocking real price check. Fails if registry or student maths drift. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const core = await import("@/lib/funnel/core");
const real = await import("@/lib/real-prices");
const { quotePrice, bundlePriceForProducts, lessonTopicTag } = core;

const kit = real.realPriceFor({ id: "cfc7540d-abe2-4025-aed5-7b8df65942e0", title: "AI Ads Profit Kit" });
assert.deepEqual(kit, { publicPriceNgn: 4999, fixedPriceNgn: 4999, worthNgn: 19999 });
for (const isStudent of [true, false]) {
  const q = quotePrice({ publicPriceNgn: 44999, launchedAt: new Date().toISOString(), fixedPriceNgn: 4999 }, { isStudent });
  assert.equal(q.priceNgn, 4999); assert.equal(q.publicPriceNgn, 4999); assert.equal(q.discountPct, 0);
}
const cases = [[9999,5999],[14999,8999],[15000,8999],[20000,11999],[29999,17999],[39999,23999],[49999,29999]];
for (const [pub, student] of cases) {
  assert.equal(quotePrice({ publicPriceNgn: pub, launchedAt: null }, { isStudent: true }).priceNgn, student, `${pub}`);
  assert.equal(quotePrice({ publicPriceNgn: pub, launchedAt: null }, { isStudent: false }).priceNgn, pub);
}
assert.equal(real.realPriceFor({ id: "x", title: "AI Ad Agency Program" }).publicPriceNgn, 29999);
// Simple Ads That Bring Buyers: ₦5,000 fixed, no student/launch discount (owner brief 2027-01-01)
const simpleAds = real.realPriceFor({ id: "x", title: "Simple Ads That Bring Buyers" });
assert.deepEqual(simpleAds, { publicPriceNgn: 5000, fixedPriceNgn: 5000 });
for (const isStudent of [true, false]) {
  const q = quotePrice({ publicPriceNgn: simpleAds.publicPriceNgn, launchedAt: new Date().toISOString(), fixedPriceNgn: simpleAds.fixedPriceNgn }, { isStudent });
  assert.equal(q.priceNgn, 5000); assert.equal(q.publicPriceNgn, 5000); assert.equal(q.discountPct, 0);
}
assert.equal(bundlePriceForProducts([{publicPriceNgn:4999,fixedPriceNgn:4999},{publicPriceNgn:9999}]), 4999 + 4999);
assert.equal(lessonTopicTag("Ad costs and targeting"), "tools");
assert.equal(lessonTopicTag("Landing page that sells"), "done_for_you");
assert.equal(lessonTopicTag("Final lesson and certificate"), "agency");
const card = await readFile(new URL("../../components/funnel/offer-card.tsx", import.meta.url), "utf8");
for (const s of ["STUDENT OFFER","Worth","One payment. Yours forever.","See everything inside","Get it now","text-[15px]","#15803D"]) assert.ok(card.includes(s), s);
assert.ok(!card.includes("26999") && !card.includes("45000"));
const mig = await readFile(new URL("../../db/migrations/0076_real_prices_clean_titles.sql", import.meta.url), "utf8");
for (const s of ["price_ngn = 4999","title_cleanup_log","9 Bonuses to Multiply Your Sales","Introduction to the AI Ads Masterclass"]) assert.ok(mig.includes(s), s);
console.log("real prices ok");

assert.deepEqual(real.grandSlamPrice("masterclass", false), {publicPriceNgn:14999, priceNgn:14999});
assert.deepEqual(real.grandSlamPrice("masterclass", true), {publicPriceNgn:14999, priceNgn:8999});
assert.deepEqual(real.grandSlamPrice("agency", false), {publicPriceNgn:29999, priceNgn:29999});
assert.deepEqual(real.grandSlamPrice("agency", true), {publicPriceNgn:29999, priceNgn:17999});
assert.deepEqual(real.grandSlamPrice("vault", false), {publicPriceNgn:9999, priceNgn:9999});
assert.deepEqual(real.grandSlamPrice("vault", true), {publicPriceNgn:9999, priceNgn:5999});
assert.deepEqual(real.grandSlamPrice("profit_kit", false), {publicPriceNgn:4999, priceNgn:4999});
assert.deepEqual(real.grandSlamPrice("profit_kit", true), {publicPriceNgn:4999, priceNgn:4999});
const salesDataSrc = await readFile(new URL("../../lib/sales-template-data.ts", import.meta.url), "utf8");
assert.ok(!salesDataSrc.includes("22,000") && !salesDataSrc.includes("22000"));
// PR86: /p currency switch + Bachs nets
const gs = await readFile(new URL("../../components/sales/grand-slam-page.tsx", import.meta.url), "utf8");
for (const s of ["Pay in Naira (₦)","Pay in Dollars ($)","values shown in naira","currency=","priceText","publicText","dsx_currency"]) assert.ok(gs.includes(s), s);
const sched = await readFile(new URL("../access-safety-scheduler.mjs", import.meta.url), "utf8");
assert.ok(sched.includes("/api/cron/bachs-backfill?window=") && sched.includes("hourly paid-but-no-access"));
const backfill = await readFile(new URL("../../lib/payments/bachs-backfill.ts", import.meta.url), "utf8");
for (const s of ["listBachs(\"/v1/payments\"","listBachs(\"/v1/refunds\"","bachs_refund","completePaidCheckout"]) assert.ok(backfill.includes(s), s);
const report = await readFile(new URL("../report-lines.mjs", import.meta.url), "utf8");
for (const s of ["Paid but no access:","Bachs dollar sales (24h)","Bachs refunds (30d, access kept"]) assert.ok(report.includes(s), s);
console.log("bachs usd nets ok");
// USD .99 rounding: legacy whole-dollar stored prices never show/charge $10/$15/$30
const usd = await import("../../lib/usd-pricing.ts");
assert.equal(usd.normalizeUsd99(10), 9.99);
assert.equal(usd.usdPublicPrice({publicPriceNgn:9999, priceUsd:10}), 9.99);
assert.equal(usd.usdPublicPrice({publicPriceNgn:14999, priceUsd:15}), 19.99);
assert.equal(usd.usdPublicPrice({publicPriceNgn:29999, priceUsd:30}), 29.99);
assert.equal(usd.usdQuote({publicPriceNgn:9999, priceUsd:10}, true), 5.99);
for (const ngn of [4999,9999,14999,20000,29999,39999,49999]) {
  for (const stu of [false,true]) {
    const v = usd.usdQuote({publicPriceNgn:ngn, priceUsd:Math.round(ngn/1000)}, stu);
    assert.ok(Math.abs(v*100 % 100 - 99) < 0.001, `${ngn} ${stu} ${v}`);
  }
}
console.log("usd .99 rounding ok");
// Exact cover alt text (owner brief 2027-01-01); other courses keep title alt.
const coverAlt = await import("@/lib/course-cover-alt");
assert.equal(
  coverAlt.courseCoverAlt("Simple Ads That Bring Buyers"),
  "Simple Ads That Bring Buyers course with 6 free bonuses",
);
assert.equal(
  coverAlt.courseCoverAlt("  simple   ads that bring buyers ", "fallback"),
  "Simple Ads That Bring Buyers course with 6 free bonuses",
);
assert.equal(coverAlt.courseCoverAlt("AI Ads Automation Masterclass"), "AI Ads Automation Masterclass");
assert.equal(coverAlt.courseCoverAlt("AI Ads Profit Kit", "AI Ads Profit Kit"), "AI Ads Profit Kit");
assert.equal(coverAlt.courseCoverAlt(null, "Course"), "Course");
console.log("course cover alt ok");
