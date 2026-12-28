// Sales-page routing: every card and funnel email button goes to
// /p/[slug]. Get it now is the main solid #C00000 button, See
// everything inside is a text link, both to the sales page. Only
// the sales page buy buttons go to checkout (bump + Paystack).
// One-click upsell files must stay untouched by this routing.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read = (p) => readFile(new URL(`../../${p}`, import.meta.url), "utf8");
let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok - ${name}`); };

await test("offer card: both actions sales page, Get solid first, See text link", async () => {
  const card = await read("components/funnel/offer-card.tsx");
  assert.equal((card.match(/href=\{salesHref\}/g) ?? []).length, 2);
  assert.ok(!card.includes("/funnel/checkout"));
  assert.ok(card.indexOf("Get it now") < card.indexOf("See everything inside"));
  assert.match(card, /bg-\[#C00000\][^"]*">\s*Get it now/);
  assert.match(card, /underline[^"]*">\s*See everything inside/);
});

await test("store, lesson, completion, welcome, dashboard: no checkout links", async () => {
  for (const f of ["components/funnel/lesson-offer.tsx","components/funnel/completion-offer.tsx","components/funnel/welcome-offer.tsx","app/(student)/dashboard/page.tsx"]) {
    const s = await read(f);
    assert.ok(!s.includes("/funnel/checkout"), f);
    assert.ok(s.includes("salesHref"), f);
  }
  const store = await read("app/(student)/store/page.tsx");
  assert.ok(!store.includes("/funnel/checkout?product="), "store card not to checkout");
  assert.match(store, /bg-\[#C00000\][^>]*>Get it now/);
  assert.match(store, /underline[^>]*>See everything inside/);
});

await test("plain fallback list: both actions to sales page", async () => {
  const list = await read("components/funnel/plain-product-list.tsx");
  assert.ok(!list.includes("/funnel/checkout"));
  assert.equal((list.match(/productPagePath\(p, "store"\)/g) ?? []).length, 2);
});

await test("funnel email main button is the sales page", async () => {
  const server = await read("lib/funnel/server.ts");
  assert.ok(server.includes("paymentUrl: detailsUrl"));
  assert.ok(!server.includes("surface=email"));
  assert.ok(server.includes('productPagePath(target, "email")'));
});

await test("sales page structure order and buy buttons", async () => {
  const page = await read("app/p/[slug]/page.tsx");
  const order = ["DigitalSkillX","copy.headline","copy.sub","<CourseMediaImage",'aria-label="Price"','buyButton("Get instant access")',
    "The problem","Why it keeps happening","What changes for you","The solution","What is inside","Time and effort",
    "Who this is for",'aria-label="Guarantee"','aria-label="What you get"',"Questions, answered plainly",'aria-label="Buy"',"P.S."];
  let last = -1;
  for (const marker of order) {
    const i = page.indexOf(marker);
    assert.ok(i > last, `order: ${marker}`);
    last = i;
  }
  assert.equal((page.match(/buyButton\("/g) ?? []).length, 4, "four buy buttons in flow");
  assert.ok(page.includes("fixed inset-x-0 bottom-0") && page.includes("sm:hidden"), "sticky phone bar");
  assert.ok(page.includes("bg-[#C00000]"), "solid #C00000 buy");
  assert.ok(page.includes("MetaPixelView"), "pixel kept");
  assert.ok(!/testimonial|bestseller/i.test(page), "no invented proof");
});

await test("only sales buy reaches checkout form; one-click untouched markers", async () => {
  const page = await read("app/p/[slug]/page.tsx");
  assert.ok(page.includes("/funnel/checkout?product="), "sales buy to checkout with bump");
  const upsell = await read("lib/funnel/upsell.ts");
  assert.ok(upsell.includes("oneClickAllowed"), "one-click logic present and unchanged by routing");
});

console.log(`\n${passed} sales routing tests passed`);

// CI rerun marker: sales routing.
