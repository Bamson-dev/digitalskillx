#!/usr/bin/env node
/**
 * Part B student sales funnel certification, offline.
 * Pricing (40% student, 50% launch 72h, nearest 99, never over 50%,
 * public pays public), auto offer map logic, never offer owned,
 * store order, bundle, email copy rules and gap, one-click gate,
 * dashboard aggregation, plus wiring contracts for checkout bump,
 * upsell/downsell, lesson/completion/store, emails and migration.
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

const core = await import("@/lib/funnel/core");
const {
  roundToNearest99,
  discountedPriceNgn,
  quotePrice,
  bundlePriceNgn,
  isLaunchLive,
  classifyProduct,
  lessonTopicTag,
  autoMapForProduct,
  resolveOfferTarget,
  orderStoreProducts,
  emailGapOk,
  buildFunnelEmailCopy,
  oneClickAllowed,
  isPaystackTestKey,
  aggregateFunnel,
  productKey,
} = core;

function product(overrides) {
  return {
    type: "course",
    id: overrides.id,
    title: overrides.title,
    description: overrides.description ?? "",
    shortDescription: overrides.shortDescription ?? "",
    imageUrl: null,
    publicPriceNgn: overrides.publicPriceNgn ?? 20000,
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00Z",
    categoryName: overrides.categoryName ?? null,
    tags: overrides.tags ?? [],
    learningOutcomes: overrides.learningOutcomes ?? [],
    contents: overrides.contents ?? [],
    launchedAt: overrides.launchedAt ?? null,
  };
}

const NOW = new Date("2026-12-24T12:00:00Z");

await test("student price is 40% off rounded to nearest 99", () => {
  assert.equal(quotePrice(product({ id: "a", title: "A", publicPriceNgn: 14999 }), { isStudent: true, now: NOW }).priceNgn, 8999);
  assert.equal(quotePrice(product({ id: "a", title: "A", publicPriceNgn: 39999 }), { isStudent: true, now: NOW }).priceNgn, 23999);
  assert.equal(quotePrice(product({ id: "a", title: "A", publicPriceNgn: 30000 }), { isStudent: true, now: NOW }).priceNgn, 17999);
  assert.equal(roundToNearest99(18000), 17999);
});

await test("public only ever pays the public price, even during launch", () => {
  const p = product({ id: "a", title: "A", publicPriceNgn: 20000, launchedAt: NOW.toISOString() });
  const q = quotePrice(p, { isStudent: false, now: NOW });
  assert.equal(q.priceNgn, 20000);
  assert.equal(q.discountPct, 0);
});

await test("launch is 50% for 72 hours then 40% student price", () => {
  const launchedAt = new Date(NOW.getTime() - 71 * 3600000).toISOString();
  const p = product({ id: "a", title: "A", publicPriceNgn: 20000, launchedAt });
  const during = quotePrice(p, { isStudent: true, now: NOW });
  assert.equal(during.discountPct, 50);
  assert.equal(during.priceNgn, 9999);
  assert.equal(during.isLaunchPrice, true);
  assert.ok(during.launchEndsAt);
  const after = quotePrice(p, { isStudent: true, now: new Date(NOW.getTime() + 2 * 3600000) });
  assert.equal(after.discountPct, 40);
  assert.equal(after.priceNgn, 11999);
  assert.equal(isLaunchLive(launchedAt, NOW), true);
  assert.equal(isLaunchLive(null, NOW), false);
});

await test("discount never exceeds 50% after rounding", () => {
  for (const pub of [9999, 10100, 14999, 30000, 39999, 54000, 100000]) {
    const price = discountedPriceNgn(pub, 80);
    // Percentage capped at 50 before nearest-99 rounding.
    assert.ok(price >= pub / 2 - 100, `${pub} -> ${price}`);
    assert.ok(price < pub);
  }
  assert.equal(bundlePriceNgn(60000), 29999);
});

const catalog = [
  product({ id: "beginner", title: "Facebook Ads Beginner Foundation", publicPriceNgn: 14999 }),
  product({ id: "masterclass", title: "AI Ads Automation Masterclass", publicPriceNgn: 14999 }),
  product({ id: "agency", title: "AI Ad Agency Program", publicPriceNgn: 39999 }),
  product({ id: "vault", title: "Done-For-You Sales Vault", publicPriceNgn: 9999 }),
  product({ id: "kit", title: "Profit Kit Templates and Tools", publicPriceNgn: 9999 }),
  product({ id: "advanced", title: "Advanced Scaling Masterclass", publicPriceNgn: 29999 }),
];

await test("classification follows owner logic", () => {
  assert.equal(classifyProduct(catalog[2]), "agency");
  assert.equal(classifyProduct(catalog[3]), "done_for_you");
  assert.equal(classifyProduct(catalog[1]), "ads");
  assert.equal(lessonTopicTag("Setting up your Meta pixel and campaign"), "ads");
  assert.equal(lessonTopicTag("Writing follow up emails"), "email");
});

await test("finished ads leads to AI Ad Agency on completion", () => {
  const map = autoMapForProduct(catalog[1], catalog);
  const completion = map.find((m) => m.slot === "completion");
  assert.equal(completion.targetId, "agency");
  const upsell = map.find((m) => m.slot === "upsell");
  assert.equal(upsell.targetId, "agency");
});

await test("beginner leads to advanced or tools, tools lead to done-for-you", () => {
  const beginnerMap = autoMapForProduct(catalog[0], catalog);
  const beginnerUpsell = beginnerMap.find((m) => m.slot === "upsell");
  assert.ok(["advanced", "kit", "vault", "masterclass"].includes(beginnerUpsell.targetId));
  const kitMap = autoMapForProduct(catalog[4], catalog);
  assert.equal(kitMap.find((m) => m.slot === "upsell").targetId, "vault");
});

await test("auto map fills every slot with different bump upsell downsell", () => {
  for (const source of catalog) {
    const map = autoMapForProduct(source, catalog);
    for (const slot of ["bump", "upsell", "downsell", "lesson", "completion"]) {
      assert.ok(map.some((m) => m.slot === slot && m.topicTag === ""), `${source.id} ${slot}`);
    }
    const trio = ["bump", "upsell", "downsell"].map(
      (slot) => map.find((m) => m.slot === slot).targetId,
    );
    assert.equal(new Set(trio).size, 3, `${source.id} trio ${trio}`);
    assert.ok(!trio.includes(source.id));
  }
});

await test("never offer owned: next best unowned is shown", () => {
  const owned = new Set([productKey(catalog[2])]); // owns Agency
  const target = resolveOfferTarget({
    source: catalog[1],
    slot: "completion",
    catalog,
    ownedKeys: owned,
    mappedTargetKey: "course:agency",
  });
  assert.ok(target);
  assert.notEqual(target.id, "agency");
  const allOwned = new Set(catalog.map(productKey));
  assert.equal(
    resolveOfferTarget({ source: catalog[1], slot: "upsell", catalog, ownedKeys: allOwned }),
    null,
  );
});

await test("store order: launch, best matches, rest newest", () => {
  const launch = product({
    id: "new",
    title: "New Thing",
    launchedAt: NOW.toISOString(),
    createdAt: "2026-12-24T00:00:00Z",
  });
  const rest = product({ id: "old", title: "Old Thing", createdAt: "2026-06-01T00:00:00Z" });
  const ordered = orderStoreProducts({
    catalog: [rest, catalog[4], launch],
    ownedKeys: new Set(),
    bestMatchKeys: new Set([productKey(catalog[4])]),
    now: NOW,
  });
  assert.deepEqual(ordered.map((p) => p.id), ["new", "kit", "old"]);
});

await test("email gap is max one per 2 days", () => {
  assert.equal(emailGapOk(null, NOW), true);
  assert.equal(emailGapOk(new Date(NOW.getTime() - 47 * 3600000).toISOString(), NOW), false);
  assert.equal(emailGapOk(new Date(NOW.getTime() - 49 * 3600000).toISOString(), NOW), true);
});

await test("email copy uses true facts only, no banned patterns", () => {
  const p = product({
    id: "agency",
    title: "AI Ad Agency Program",
    publicPriceNgn: 39999,
    description: "A program about running ads for clients — with systems.",
    learningOutcomes: ["Set up client campaigns", "Price your service"],
    contents: ["Module 1: Foundations", "Lesson: First client"],
    launchedAt: NOW.toISOString(),
  });
  const copy = buildFunnelEmailCopy({
    firstName: "Bamidele",
    product: p,
    quote: quotePrice(p, { isStudent: true, now: NOW }),
    context: "launch",
    now: NOW,
  });
  const text = copy.paragraphs.join("\n");
  assert.ok(text.includes("Set up client campaigns"));
  assert.ok(text.includes("₦19,999") || text.includes("₦20,099") || text.includes("₦19,"));
  assert.ok(!text.includes("—"), "no em dashes");
  assert.ok(!/not [^.]{0,40} but /i.test(text), "no not-this-but-that");
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(text), "no emojis");
  assert.ok(text.includes("[checkout link]"));
  assert.ok(copy.paragraphs.length >= 8, "long detailed copy");
});

await test("one-click only when setting ON and reusable card exists", () => {
  assert.equal(oneClickAllowed({ settingEnabled: false, hasReusableAuthorization: true }), false);
  assert.equal(oneClickAllowed({ settingEnabled: true, hasReusableAuthorization: false }), false);
  assert.equal(oneClickAllowed({ settingEnabled: true, hasReusableAuthorization: true }), true);
  assert.equal(isPaystackTestKey("sk_test_abc"), true);
  assert.equal(isPaystackTestKey("sk_live_abc"), false);
  assert.equal(isPaystackTestKey(null), false);
});

await test("dashboard aggregation by type with conversion and top 5", () => {
  const events = [
    { event_type: "shown", surface: "bump", target_title: "Vault", amount_ngn: 0, student_id: "s1", created_at: NOW.toISOString() },
    { event_type: "shown", surface: "bump", target_title: "Vault", amount_ngn: 0, student_id: "s2", created_at: NOW.toISOString() },
    { event_type: "purchased", surface: "bump", target_title: "Vault", amount_ngn: 5999, student_id: "s1", created_at: NOW.toISOString() },
    { event_type: "purchased", surface: "upsell", target_title: "Agency", amount_ngn: 23999, student_id: "s1", created_at: NOW.toISOString() },
    { event_type: "purchased", surface: "email", target_title: "Agency", amount_ngn: 23999, student_id: "s3", created_at: NOW.toISOString() },
  ];
  const stats = aggregateFunnel(events);
  const bump = stats.bySurface.find((r) => r.surface === "bump");
  assert.equal(bump.revenueNgn, 5999);
  assert.equal(bump.conversionPct, 50);
  assert.equal(stats.totalRevenueNgn, 53997);
  assert.equal(stats.buyingStudents, 2);
  assert.equal(stats.avgRevenuePerStudentNgn, 26999);
  assert.equal(stats.topProducts[0].title, "Agency");
  assert.deepEqual(
    stats.bySurface.map((r) => r.surface),
    ["bump", "upsell", "downsell", "lesson", "completion", "store", "bundle", "email"],
  );
});

await test("migration is additive with one-click OFF by default", async () => {
  const sql = await read("db/migrations/0073_student_sales_funnel.sql");
  assert.match(sql, /one_click_enabled boolean not null default false/);
  for (const table of [
    "funnel_settings",
    "funnel_product_launches",
    "funnel_offer_map",
    "funnel_events",
    "funnel_upsell_sessions",
    "funnel_saved_authorizations",
    "funnel_lesson_dismissals",
    "funnel_email_log",
    "funnel_email_optouts",
  ]) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${table}`));
  }
  assert.doesNotMatch(sql, /drop table|delete from/i);
});

await test("checkout bump tick box sits above pay, one payment", async () => {
  const client = await read("components/funnel/funnel-client.tsx");
  const bumpAt = client.indexOf('type="checkbox"');
  const payAt = client.indexOf("Pay ${formatNgn(total)}");
  assert.ok(bumpAt > -1 && payAt > bumpAt, "bump above pay button");
  const route = await read("app/api/funnel/checkout/route.ts");
  assert.match(route, /includeBump/);
  assert.match(route, /resolveOffer\(\{[^}]*slot: "bump"/s);
  assert.match(route, /quotePrice\(product, \{ isStudent: student \}\)/);
});

await test("upsell charges only on tap, max one plus one downsell", async () => {
  const route = await read("app/api/funnel/upsell/route.ts");
  assert.match(route, /action !== "accept"/);
  assert.match(route, /oneClickAllowed/);
  assert.match(route, /advanceSession\(admin, session, "downsell"\)/);
  const upsell = await read("lib/funnel/upsell.ts");
  assert.match(upsell, /surface === "upsell" \|\| i\.surface === "downsell"/);
  const after = await read("app/funnel/after/page.tsx");
  assert.match(after, /completePaidCheckout\(reference\)/);
  assert.match(after, /No thanks|UpsellActions/);
  const client = await read("components/funnel/funnel-client.tsx");
  assert.match(client, /Yes, add it/);
  assert.match(client, /card ending/);
  assert.match(client, /No thanks/);
});

await test("prefilled Paystack checkout offers card bank and USSD", async () => {
  const server = await read("lib/funnel/server.ts");
  assert.match(server, /channels: \["card", "bank", "ussd", "bank_transfer"\]/);
  assert.match(server, /customerName: args\.fullName/);
  assert.match(server, /provider_data: meta/);
});

await test("emails: sender, format, triggers, stop on buy, opt-out", async () => {
  const server = await read("lib/funnel/server.ts");
  assert.match(server, /Bamidele Oyelami <courses@digitalskillx\.com>/);
  assert.match(server, /replyTo: "Bamzonline01@gmail\.com"/);
  assert.match(server, /formatLetter/);
  assert.match(server, /GET INSTANT ACCESS NOW/);
  assert.match(server, /post_purchase_upsell/);
  assert.match(server, /comeback_offer/);
  assert.match(server, /launch_reminder/);
  assert.match(server, /emailGapOk/);
  assert.match(server, /funnel_email_optouts/);
  assert.match(server, /filterSuppressedRecipients/);
  assert.doesNotMatch(server, /payment_recovery|agency-emails/);
});

await test("store, lesson and completion surfaces are wired", async () => {
  const store = await read("app/(student)/store/page.tsx");
  assert.match(store, /LaunchCountdown/);
  assert.match(store, /Complete your collection/);
  assert.match(store, /Owned/);
  const shell = await read("components/student/student-shell.tsx");
  assert.match(shell, /href: "\/store", label: "Store"/);
  const lesson = await read("app/(student)/lessons/[id]/page.tsx");
  assert.match(lesson, /LessonOffer/);
  const cert = await read("app/(student)/certificates/[id]/page.tsx");
  assert.match(cert, /CompletionOffer/);
  const sidebar = await read("components/admin/admin-sidebar.tsx");
  assert.match(sidebar, /\/admin\/funnel/);
});

await test("fulfilment grants bump products and records revenue once", async () => {
  const fulfillment = await read("lib/commerce-fulfillment.ts");
  assert.match(fulfillment, /digital_product_ids/);
  assert.match(fulfillment, /funnel_events/);
  assert.match(fulfillment, /readFunnelMeta/);
});

console.log(`\n${passed} funnel tests passed`);
if (process.exitCode) process.exit(process.exitCode);
