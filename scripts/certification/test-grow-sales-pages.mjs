#!/usr/bin/env node
/**
 * Part 2 + 3 grow sales certification, offline.
 * /p slug stability and resolution, sales page copy from true facts
 * only (no em dash, emoji, pidgin markers or not-this-but-that in
 * generated copy), guarantee verbatim only, student vs public price
 * through lib/funnel pricing, listing fallbacks and audit NEEDS YOU
 * prices, lesson title and length display, plus wiring contracts
 * for store, lesson, completion, email, pixel and admin audit.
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
    console.error(err);
    process.exitCode = 1;
  }
}

const pp = await import("@/lib/product-pages");
const core = await import("@/lib/funnel/core");
const lessonDisplay = await import("@/lib/lesson-display");
const {
  productSlug,
  productPagePath,
  findProductBySlug,
  buildProductPageCopy,
  extractGuarantee,
  fallbackSummary,
  auditListing,
  cleanDisplayCopy,
} = pp;
const { quotePrice } = core;

function product(overrides = {}) {
  return {
    type: overrides.type ?? "course",
    id: overrides.id ?? "11111111-2222-3333-4444-555555555555",
    title: overrides.title ?? "AI Ads Automation Masterclass",
    description:
      overrides.description ??
      "Learn how to run Facebook ads that sell.\n\nYou set up campaigns step by step.",
    shortDescription: overrides.shortDescription ?? "Run ads with AI help.",
    imageUrl: overrides.imageUrl ?? null,
    publicPriceNgn: overrides.publicPriceNgn ?? 14999,
    createdAt: "2026-01-01T00:00:00Z",
    categoryName: overrides.categoryName ?? "Advertising",
    tags: overrides.tags ?? ["meta ads"],
    learningOutcomes: overrides.learningOutcomes ?? ["Set up a campaign"],
    contents: overrides.contents ?? ["Module One", "First lesson"],
    launchedAt: overrides.launchedAt ?? null,
    lessonCount: overrides.lessonCount ?? 12,
    moduleCount: overrides.moduleCount ?? 3,
    ...overrides.extra,
  };
}

await test("slug is title plus stable id suffix, path carries surface", () => {
  const p = product();
  assert.equal(productSlug(p), "ai-ads-automation-masterclass-11111111");
  assert.equal(productPagePath(p, "lesson"), "/p/ai-ads-automation-masterclass-11111111?surface=lesson");
  assert.equal(productSlug(product({ title: "Done-For-You Sales Vault!" })).startsWith("done-for-you-sales-vault-"), true);
});

await test("slug resolves exact, after a title edit, and by bare id", () => {
  const p = product();
  const renamed = product({ title: "New Name Entirely" });
  assert.equal(findProductBySlug([p], productSlug(p))?.id, p.id);
  assert.equal(findProductBySlug([renamed], productSlug(p))?.id, p.id);
  assert.equal(findProductBySlug([p], p.id)?.id, p.id);
  assert.equal(findProductBySlug([p], "ai-ads-automation-masterclass")?.id, p.id);
  assert.equal(findProductBySlug([p], "nope-nope"), null);
});

await test("public pays public, student pays student price from lib/funnel", () => {
  const p = product();
  assert.equal(quotePrice(p, { isStudent: false }).priceNgn, 14999);
  const student = quotePrice(p, { isStudent: true });
  assert.equal(student.isStudentPrice, true);
  assert.ok(student.priceNgn < 14999 && String(student.priceNgn).endsWith("99"));
});

await test("copy uses true facts, clean rules, no invented claims", () => {
  const p = product({
    title: "Facebook Ads Basics",
    description: "Ads are hard — really hard 🔥.\n\nThis course shows the setup.",
  });
  const copy = buildProductPageCopy({
    product: p,
    quote: quotePrice(p, { isStudent: false }),
    isStudent: false,
    guarantee: null,
  });
  const all = [
    copy.headline,
    copy.sub ?? "",
    ...copy.problem,
    ...copy.inside,
    ...copy.whoFor,
    ...copy.faqs.flatMap((f) => [f.question, f.answer]),
  ].join("\n");
  assert.ok(!/[—–]/.test(all), "no em or en dash");
  assert.ok(!/[\u{1F000}-\u{1FAFF}]/u.test(all), "no emoji");
  assert.ok(!/\bnot\b[^.]*\bbut\b/i.test(all), "no not-this-but-that");
  assert.equal(copy.guarantee, null);
  assert.ok(!/guarantee/i.test(all), "no guarantee invented");
  assert.equal(copy.insideCountLabel, "3 modules, 12 lessons");
  assert.ok(copy.inside.includes("Set up a campaign"));
  assert.ok(copy.whoFor.length > 0);
  assert.ok(copy.faqs.some((f) => /card, bank transfer or USSD/.test(f.answer)));
});

await test("guarantee only verbatim from data, shown once", () => {
  const verbatim = "Our guarantee: if you finish the course and make no sale in 30 days, email us for a full refund.";
  assert.equal(extractGuarantee({ offerGuarantee: verbatim, description: "x" }), verbatim);
  assert.equal(
    extractGuarantee({ description: `Great course. ${verbatim} Join today.` }),
    verbatim,
  );
  assert.equal(extractGuarantee({ description: "Great course. Join today." }), null);
  const p = product({ title: "Facebook Ads Basics", description: `Great course. ${verbatim}` });
  const copy = buildProductPageCopy({
    product: p,
    quote: quotePrice(p, { isStudent: true }),
    isStudent: true,
    guarantee: verbatim,
  });
  assert.equal(copy.guarantee, verbatim);
  assert.ok(!copy.problem.join(" ").includes(verbatim), "not duplicated in problem");
});

await test("fallback summary from real contents, null when nothing true", () => {
  assert.equal(
    fallbackSummary({ shortDescription: "", description: "", contents: ["A One", "B Two", "C Three"] }),
    "Covers A One, B Two and C Three.",
  );
  assert.equal(fallbackSummary({ description: "First sentence here. Second one." }), "First sentence here. Second one.");
  assert.equal(fallbackSummary({}), null);
  assert.equal(cleanDisplayCopy("Hello — world 🔥"), "Hello, world");
});

await test("audit flags fallbacks and NEEDS YOU prices, never invents", () => {
  const missing = auditListing({
    product: product({ shortDescription: "", description: "", imageUrl: null }),
    genericLessonTitles: 2,
    lessonsMissingLength: 3,
  });
  assert.ok(missing.issues.includes("missing_cover"));
  assert.ok(missing.issues.includes("missing_description"));
  assert.ok(missing.issues.includes("generic_lesson_titles"));
  assert.ok(missing.issues.includes("missing_lesson_lengths"));
  assert.equal(missing.needsYou, false);
  assert.ok(missing.fallbackSummary?.startsWith("Covers"));

  const usdOnly = auditListing({
    product: product({ publicPriceNgn: 0 }),
    priceUsd: 29.99,
  });
  assert.equal(usdOnly.needsYou, true);
  assert.ok(usdOnly.issues.includes("price_needs_you"));

  const digitalZero = auditListing({
    product: product({ type: "digital_product", publicPriceNgn: 0 }),
  });
  assert.equal(digitalZero.needsYou, true);

  const free = auditListing({ product: product({ publicPriceNgn: 0 }), priceUsd: 0 });
  assert.equal(free.needsYou, false);
  assert.ok(free.issues.includes("confirm_free"));

  const clean = auditListing({
    product: product({ imageUrl: "https://example.com/cover.jpg" }),
  });
  assert.deepEqual(clean.issues, []);
});

await test("lesson titles hide raw links and generic names, lengths round", () => {
  assert.equal(
    lessonDisplay.displayStudentLessonTitle("https://drive.google.com/file/d/abc", "Lesson 4"),
    "Lesson 4",
  );
  assert.equal(lessonDisplay.displayStudentLessonTitle("Imported from YouTube", "Lesson 2"), "Lesson 2");
  assert.equal(lessonDisplay.displayStudentLessonTitle("  Real   Title "), "Real Title");
  assert.equal(lessonDisplay.formatLessonDuration(90.6), "1:31");
  assert.equal(lessonDisplay.formatLessonDuration(0), null);
  assert.equal(lessonDisplay.formatLessonDuration(null), null);
  assert.equal(lessonDisplay.formatLessonDuration(3661), "1:01:01");
});

await test("wiring: /p page, checkout buy, pixel, links, audit, cover", async () => {
  const page = await read("app/p/[slug]/page.tsx");
  assert.ok(page.includes("imported_landing_pages"), "imported pages keep priority");
  assert.ok(page.includes("loadFunnelCatalog"), "every published paid product");
  assert.ok(page.includes("quotePrice"), "lib/funnel pricing");
  assert.ok(page.includes("isPaidStudent"), "student price only for paid students");
  assert.ok(page.includes("/funnel/checkout?product="), "buy goes to funnel checkout with bump and upsell");
  assert.ok(page.includes("resolveMetaPixelId"), "same pixel as checkout");
  assert.ok(page.includes("list-disc"), "left bullets");
  assert.ok(!page.includes('track", "Purchase"'), "no purchase event on view");

  const pixel = await read("components/product-pages/meta-pixel-view.tsx");
  assert.ok(pixel.includes("ViewContent") && !pixel.includes('"Purchase"'));

  const store = await read("app/(student)/store/page.tsx");
  assert.ok(store.includes("productPagePath(product, \"store\")"));
  assert.ok(!store.includes("/funnel/checkout?product="), "store card goes to sales page, not checkout");

  const lesson = await read("components/funnel/lesson-offer.tsx");
  assert.ok(lesson.includes('productPagePath(offer.product, "lesson")'));
  const completion = await read("components/funnel/completion-offer.tsx");
  assert.ok(completion.includes('productPagePath(offer.product, "completion")'));

  const server = await read("lib/funnel/server.ts");
  assert.ok(server.includes("productPagePath(target, \"email\")"), "email details link");
  assert.ok(!server.includes("surface=email"), "email button goes to sales page, not checkout");
  assert.ok(server.includes("paymentUrl: detailsUrl"), "email main button is the sales page");

  const audit = await read("app/(admin)/admin/(panel)/listings-audit/page.tsx");
  assert.ok(audit.includes("NEEDS YOU"));
  assert.ok(audit.includes("includeZeroPrice"));

  const cover = await read("components/marketplace/course-thumbnail-placeholder.tsx");
  assert.ok(cover.includes("subtitle"));
  assert.ok(!/bestseller|rating|stars/i.test(cover), "no fake badges");
});

console.log(`\n${passed} grow sales page tests passed`);
if (process.exitCode) process.exit(process.exitCode);
