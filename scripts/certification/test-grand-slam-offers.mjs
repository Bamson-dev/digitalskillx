#!/usr/bin/env node
/**
 * Part 3 Grand Slam sales pages and cards, offline.
 * Structured offer data for Masterclass, Agency, Vault and Profit Kit,
 * generic fallback from real contents, verbatim guarantees only, no
 * invented values, card contract, red price only, Not now welcome only.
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

const offers = await import("@/lib/grand-slam-offers");
const pp = await import("@/lib/product-pages");
const core = await import("@/lib/funnel/core");
const { grandSlamOffer, grandSlamKey, offerSaveNgn, GRAND_SLAM_COPY_GAPS } = offers;
const { buildProductPageCopy } = pp;
const { quotePrice } = core;

function product(overrides = {}) {
  return {
    type: "course",
    id: overrides.id ?? "11111111-2222-3333-4444-555555555555",
    title: overrides.title ?? "Some Course",
    description: overrides.description ?? "",
    shortDescription: overrides.shortDescription ?? "",
    imageUrl: null,
    publicPriceNgn: overrides.publicPriceNgn ?? 9999,
    createdAt: "2026-01-01T00:00:00Z",
    categoryName: null,
    tags: [],
    learningOutcomes: overrides.learningOutcomes ?? [],
    contents: overrides.contents ?? [],
    launchedAt: null,
    lessonCount: 10,
    moduleCount: 2,
  };
}

const KNOWN = [
  ["AI Ads Automation Masterclass", "masterclass", 14999],
  ["AI Ad Agency Program", "agency", 39999],
  ["Done-For-You Sales Vault", "vault", 9999],
  ["AI Ads Profit Kit", "profit_kit", 45000],
];

await test("known products resolve by title and by id, generic otherwise", () => {
  for (const [title, key] of KNOWN) {
    assert.equal(grandSlamKey(product({ title })), key);
  }
  assert.equal(
    grandSlamKey(product({ id: "dd37c19c-2f01-4be2-b7bb-5723b6188cc7", title: "Renamed" })),
    "vault",
  );
  assert.equal(grandSlamKey(product({ title: "Build Software With AI" })), "generic");
});

await test("every known offer has headline, result line and 4 outcome bullets, no raw module names", () => {
  for (const [title] of KNOWN) {
    const offer = grandSlamOffer({ product: product({ title }) });
    assert.ok(offer.headline.length > 3, title);
    assert.ok(offer.resultLine && offer.resultLine.length > 10, title);
    assert.equal(offer.outcomeBullets.length, 4, title);
    for (const bullet of offer.outcomeBullets) {
      assert.ok(!/^\s*module\s*\d+/i.test(bullet), `${title}: ${bullet}`);
      assert.ok(!/[—–]/.test(bullet), `${title} dash`);
      assert.ok(!/[\u{1F000}-\u{1FAFF}]/u.test(bullet), `${title} emoji`);
    }
    assert.ok(offer.inside.length >= 6, `${title} inside list`);
  }
});

await test("agency guarantee verbatim, vault bonus value only, no invented stack", () => {
  const agency = grandSlamOffer({ product: product({ title: "AI Ad Agency Program" }) });
  assert.equal(
    agency.guarantee,
    "Apply what I teach. If you don't get a client within 30 days, email me and I'll refund your money.",
  );
  assert.equal(agency.totalValueNgn, null);
  assert.deepEqual(
    agency.bonuses.map((b) => [b.name, b.valueNgn]),
    [["The Done-For-You Sales Vault", 9999]],
  );
  assert.ok(agency.inside.every((item) => item.valueNgn === undefined));
});

await test("vault and profit kit state no guarantee and no values", () => {
  for (const title of ["Done-For-You Sales Vault", "AI Ads Profit Kit"]) {
    const offer = grandSlamOffer({ product: product({ title }) });
    assert.equal(offer.guarantee, null, title);
    assert.equal(offer.totalValueNgn, null, title);
    assert.ok(
      [...offer.inside, ...offer.bonuses].every((item) => item.valueNgn === undefined),
      title,
    );
  }
  const vault = grandSlamOffer({ product: product({ title: "Done-For-You Sales Vault" }) });
  assert.equal(vault.inside.length, 10);
});

await test("masterclass guarantee, bonuses and total verbatim from live page", () => {
  const offer = grandSlamOffer({ product: product({ title: "AI Ads Automation Masterclass" }) });
  assert.equal(offer.exactCopy, true);
  assert.match(offer.guarantee, /14 days of launching it/);
  assert.match(offer.guarantee, /refund your full ₦14,999/);
  assert.match(offer.guarantee, /Meta advertising budget is separate/);
  assert.equal(offer.totalValueNgn, 540000);
  const bonusNames = offer.bonuses.map((b) => b.name);
  for (const name of [
    "Facebook Multiple Pages Training",
    "The AI Ad Agent Command Vault",
    "The Hook and Angle Bank",
    "The Money-Saver Launch Checklist",
    "The 30-Day Profit Tracker",
    "The Ad Account Protection System",
    "The WhatsApp Closing Machine",
    "The Irresistible Offer Builder",
    "The Nigerian Money Calendar",
  ]) {
    assert.ok(bonusNames.includes(name), name);
  }
  const stack =
    offer.inside.reduce((sum, item) => sum + (item.valueNgn ?? 0), 0) +
    offer.bonuses.reduce((sum, item) => sum + (item.valueNgn ?? 0), 0);
  assert.equal(stack, 540000);
});

await test("vault student price 9999 to 5999 saves 4000", () => {
  const vault = product({ title: "Done-For-You Sales Vault", publicPriceNgn: 9999 });
  const quote = quotePrice(vault, { isStudent: true });
  assert.equal(quote.publicPriceNgn, 9999);
  assert.equal(quote.priceNgn, 5999);
  assert.equal(offerSaveNgn(quote.publicPriceNgn, quote.priceNgn), 4000);
  assert.equal(offerSaveNgn(9999, 9999), 0);
});

await test("generic offer uses real contents only and extracted guarantee verbatim", () => {
  const guarantee = "Our guarantee: finish it in 30 days or email us for a refund.";
  const offer = grandSlamOffer({
    product: product({
      title: "Build Software With AI",
      shortDescription: "Build and sell software with AI help.",
      learningOutcomes: ["Plan the app", "Build the first version"],
      contents: ["Module 1: Start", "Launch checklist"],
    }),
    guarantee,
  });
  assert.equal(offer.key, "generic");
  assert.equal(offer.guarantee, guarantee);
  assert.equal(offer.totalValueNgn, null);
  assert.equal(offer.outcomeBullets.length, 4);
  assert.ok(offer.outcomeBullets.includes("Plan the app"));
});

await test("sales page copy carries structured offer, bonuses and who not for", () => {
  const masterclass = product({ title: "AI Ads Automation Masterclass", publicPriceNgn: 14999 });
  const copy = buildProductPageCopy({
    product: masterclass,
    quote: quotePrice(masterclass, { isStudent: true }),
    isStudent: true,
    guarantee: null,
  });
  assert.equal(copy.offer.key, "masterclass");
  assert.equal(copy.outcomeBullets.length, 4);
  assert.ok(copy.bonuses.length >= 9);
  assert.equal(copy.totalValueNgn, 540000);
  assert.ok(copy.whoFor.length >= 5);
  assert.ok(copy.whoNotFor.length >= 3);
  assert.match(copy.guarantee, /Sales or Your Money Back|14 days/);
  const all = [copy.headline, copy.sub ?? "", ...copy.outcomeBullets, ...copy.inside].join("\n");
  assert.ok(!/[—–]/.test(all), "no em or en dash in structured copy");
});

await test("exact copy gaps are recorded, not hidden", () => {
  assert.ok(GRAND_SLAM_COPY_GAPS.length >= 3);
  assert.ok(GRAND_SLAM_COPY_GAPS.some((gap) => gap.startsWith("Vault:")));
  assert.ok(GRAND_SLAM_COPY_GAPS.some((gap) => gap.startsWith("Agency:")));
  assert.ok(GRAND_SLAM_COPY_GAPS.some((gap) => gap.startsWith("Profit Kit:")));
});

await test("card contract: both buttons to sales page, Get it now solid, See text link, crossed price, save, mobile stack", async () => {
  const card = await read("components/funnel/offer-card.tsx");
  assert.ok(card.includes("See everything inside"));
  assert.ok(card.includes("Get it now"));
  assert.ok(card.includes("line-through"), "crossed public price");
  assert.ok(card.includes("You save"));
  assert.ok(card.includes("outcomeBullets.slice(0, 4)"));
  assert.ok(card.includes("flex-col"), "mobile first stack");
  assert.ok(card.includes("bg-[#C00000]"), "Get it now solid #C00000");
  assert.ok(!card.includes("checkoutHref") && !card.includes("/funnel/checkout"), "card never goes to checkout");
  assert.equal((card.match(/href=\{salesHref\}/g) ?? []).length, 2, "both card actions to the sales page");
  assert.ok(card.indexOf("Get it now") < card.indexOf("See everything inside"), "Get it now is the main action");
});

await test("not now only on welcome card", async () => {
  const welcome = await read("components/funnel/welcome-offer.tsx");
  const lesson = await read("components/funnel/lesson-offer.tsx");
  const lessonCard = await read("components/funnel/lesson-offer-card.tsx");
  const completion = await read("components/funnel/completion-offer.tsx");
  assert.ok(welcome.includes("onNotNow"), "welcome passes Not now");
  assert.ok(!lesson.includes("onNotNow") && !lessonCard.includes("onNotNow"));
  assert.ok(!completion.includes("onNotNow"));
  assert.ok(lesson.includes("GrandSlam") || lesson.includes("grandSlamOffer"));
  assert.ok(completion.includes("GrandSlamOfferCard"));
  assert.ok(welcome.includes("salesHref") && !welcome.includes("checkoutHref"));
});

await test("sales page renders stack, bonuses, guarantee title, red buy buttons", async () => {
  const page = await read("app/p/[slug]/page.tsx");
  assert.ok(page.includes("outcomeBullets"));
  assert.ok(page.includes("Bonuses included"));
  assert.ok(page.includes("totalValueNgn"));
  assert.ok(page.includes("whoNotFor"));
  assert.ok(page.includes("guaranteeTitle"));
  assert.ok(page.includes("Get it now"));
  assert.ok(page.includes("You save"));
  assert.ok(page.includes("bg-[#C00000]"), "buy buttons solid #C00000");
  assert.ok(page.includes('buyButton("Get instant access")'), "top buy label");
  assert.equal((page.match(/buyButton\("/g) ?? []).length, 4, "four buy buttons in page flow");
  assert.ok(page.includes("sm:hidden") && page.includes("fixed inset-x-0 bottom-0"), "sticky phone bar");
});

console.log(`\n${passed} grand slam offer tests passed`);
if (process.exitCode) process.exit(process.exitCode);
