#!/usr/bin/env node
/**
 * Zero-price ("Free") course decision, offline.
 * Known row: course 71968b28... "How To Target Buyers With Money
 * Using Facebook Ads" / "How To Target Buyers Online In 2026",
 * published, zero price. Rule, applied generally: labelled "Free",
 * excluded from store/offers/bundle/student-price logic, remains
 * published and accessible to enrolled students.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFile(join(root, rel), "utf8");

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok  ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.log(`::error::test-zero-price-course ${name}: ${String(err?.message ?? err).slice(0, 400)}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const { isZeroPriceCourse, freeCourseLabel, isSellableProduct, filterSellableProducts } =
  await import("@/lib/free-course");
const {
  quotePrice,
  bundlePriceForProducts,
  rankCandidates,
  autoMapForProduct,
  resolveOfferTarget,
  orderStoreProducts,
  productKey,
} = await import("@/lib/funnel/core");
const { recommendCourses } = await import("@/lib/recommendations");

function product(overrides) {
  return {
    type: "course",
    id: overrides.id,
    title: overrides.title,
    description: "",
    shortDescription: "",
    imageUrl: null,
    publicPriceNgn: overrides.publicPriceNgn ?? 20000,
    fixedPriceNgn: overrides.fixedPriceNgn,
    createdAt: "2026-01-01T00:00:00Z",
    categoryName: null,
    tags: [],
    learningOutcomes: [],
    contents: [],
    launchedAt: overrides.launchedAt ?? null,
  };
}

const NOW = new Date("2026-12-28T12:00:00Z");
const freeCourse = product({
  id: "71968b28-free",
  title: "How To Target Buyers Online In 2026",
  publicPriceNgn: 0,
});
const paidA = product({ id: "paid-a", title: "AI Ads Automation Masterclass", publicPriceNgn: 14999 });
const paidB = product({ id: "paid-b", title: "Done-For-You Sales Vault", publicPriceNgn: 9999 });
const catalog = [freeCourse, paidA, paidB];

await test("zero-price course is labelled Free, paid course is not", () => {
  assert.equal(isZeroPriceCourse({ price_ngn: 0, price_usd: 0 }), true);
  assert.equal(freeCourseLabel({ price_ngn: 0, price_usd: 0 }), "Free");
  assert.equal(isZeroPriceCourse({ price_ngn: 0, price_usd: 999 }), false);
  assert.equal(isZeroPriceCourse({ price_ngn: 14999, price_usd: 0 }), false);
  assert.equal(freeCourseLabel({ price_ngn: 14999, price_usd: 0 }), null);
});

await test("fixed-price product stays sellable, zero-price does not", () => {
  assert.equal(isSellableProduct(freeCourse), false);
  assert.equal(isSellableProduct(paidA), true);
  assert.equal(
    isSellableProduct(product({ id: "kit", title: "Profit Kit", publicPriceNgn: 0, fixedPriceNgn: 4999 })),
    true,
  );
  assert.deepEqual(filterSellableProducts(catalog).map((p) => p.id), ["paid-a", "paid-b"]);
});

await test("excluded from the student store", () => {
  const ordered = orderStoreProducts({
    catalog,
    ownedKeys: new Set(),
    bestMatchKeys: new Set([productKey(freeCourse)]),
    now: NOW,
  });
  assert.deepEqual(ordered.map((p) => p.id).sort(), ["paid-a", "paid-b"]);
});

await test("excluded from every offer slot and mapped targets", () => {
  for (const slot of ["bump", "upsell", "downsell", "lesson", "completion"]) {
    const ranked = rankCandidates(paidA, catalog, slot);
    assert.ok(!ranked.some((p) => p.id === freeCourse.id), slot);
  }
  const map = autoMapForProduct(paidA, catalog);
  assert.ok(map.length > 0);
  assert.ok(!map.some((m) => m.targetId === freeCourse.id));
  const target = resolveOfferTarget({
    source: paidA,
    slot: "upsell",
    catalog,
    ownedKeys: new Set(),
    mappedTargetKey: productKey(freeCourse),
  });
  assert.ok(target);
  assert.notEqual(target.id, freeCourse.id);
});

await test("excluded from the complete-collection bundle price", () => {
  assert.equal(
    bundlePriceForProducts([freeCourse, paidA, paidB]),
    bundlePriceForProducts([paidA, paidB]),
  );
  assert.equal(bundlePriceForProducts([freeCourse]), 0);
});

await test("student/launch price logic never discounts a free course", () => {
  const launchedFree = { ...freeCourse, launchedAt: NOW.toISOString() };
  for (const isStudent of [true, false]) {
    const q = quotePrice(launchedFree, { isStudent, now: NOW });
    assert.equal(q.priceNgn, 0);
    assert.equal(q.publicPriceNgn, 0);
    assert.equal(q.discountPct, 0);
    assert.equal(q.isStudentPrice, false);
    assert.equal(q.isLaunchPrice, false);
  }
});

await test("excluded from dashboard recommendations", () => {
  const recs = recommendCourses({
    catalog: [
      { id: freeCourse.id, title: freeCourse.title, price_ngn: 0, price_usd: 0 },
      { id: paidA.id, title: paidA.title, price_ngn: 14999, price_usd: 0 },
    ],
    ownedIds: [],
    limit: 4,
  });
  assert.deepEqual(recs.map((r) => r.course.id), [paidA.id]);
});

await test("wiring: paid-only catalog, Free label for enrolled, access untouched", async () => {
  const server = await read("lib/funnel/server.ts");
  // Store/offers/checkout catalog is paid-only at the query level.
  assert.match(server, /courseQuery\.gt\("price_ngn", 0\)/);
  const myCourses = await read("app/(student)/courses/page.tsx");
  assert.match(myCourses, /freeCourseLabel\(course\)/);
  const dashboard = await read("app/(student)/dashboard/page.tsx");
  assert.match(dashboard, /freeCourseLabel\(course\)/);
  // Enrolled access path has no price gate: enrolment row decides.
  const enrollments = await read("lib/student-enrollments.ts");
  assert.match(enrollments, /from\("enrollments"\)/);
  assert.doesNotMatch(enrollments, /price_ngn.*gt|gt\("price_ngn"/);
  // Catalog card already labels zero-price courses Free.
  const card = await read("components/marketplace/course-card.tsx");
  assert.match(card, /isFree \? "Free"/);
});

console.log(`\n${passed} passed`);
if (process.exitCode) process.exit(process.exitCode);
