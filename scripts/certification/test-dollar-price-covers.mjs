#!/usr/bin/env node
/** Dollar price cents, free rule, and cover URL regressions (2027-01-02). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(join(root, p), "utf8");

const currency = await import("../../lib/currency.ts");
const usd = await import("../../lib/usd-pricing.ts");
const media = await import("../../lib/media-url.ts");

// Free only when BOTH prices are zero, in either currency mode.
assert.equal(currency.isCourseFree({ price_ngn: 5000, price_usd: 0 }, "USD"), false);
assert.equal(currency.isCourseFree({ price_ngn: 5000, price_usd: 0 }, "NGN"), false);
assert.equal(currency.isCourseFree({ price_ngn: 0, price_usd: 0 }, "USD"), true);
assert.equal(currency.isCourseFree({ price_ngn: 0, price_usd: 4.99 }, "NGN"), false);
assert.equal(currency.isCatalogCourseFree({ price_ngn: 5000, price_usd: 0 }), false);

// Exact cents win; legacy whole-dollar storage keeps canonical display.
assert.equal(usd.usdPublicPrice({ publicPriceNgn: 5000, priceUsd: 4.99 }), 4.99);
assert.equal(usd.usdPublicPrice({ publicPriceNgn: 5000, priceUsd: 7.49 }), 7.49);
assert.equal(usd.usdPublicPrice({ publicPriceNgn: 14999, priceUsd: 15 }), 19.99);
assert.equal(usd.usdPublicPrice({ publicPriceNgn: 14999, priceUsd: 19.99 }), 19.99);
assert.equal(usd.usdPublicPrice({ publicPriceNgn: 9999, priceUsd: 9.99 }), 9.99);
assert.equal(usd.usdPublicPrice({ publicPriceNgn: 5000, priceUsd: 0 }), null);
assert.equal(
  usd.usdQuote({ publicPriceNgn: 5000, priceUsd: 4.99, fixedPriceNgn: 5000 }, true),
  4.99,
);

// Cover URLs: relative and absolute storage addresses both display.
assert.equal(
  media.normalizeMediaUrl("/api/storage/public-assets/courses/x/cover.jpg"),
  "/api/storage/public-assets/courses/x/cover.jpg",
);
assert.equal(
  media.normalizeMediaUrl("https://www.digitalskillx.com/api/storage/public-assets/courses/x/cover.jpg"),
  "https://www.digitalskillx.com/api/storage/public-assets/courses/x/cover.jpg",
);
assert.equal(media.normalizeMediaUrl(""), null);

// Source guards: server free enrol, admin exact save, upload relative,
// image hosts, migration shape.
const init = read("app/api/payments/initialize/route.ts");
assert.match(init, /isCatalogCourseFree\(course\)/);
assert.doesNotMatch(init, /isCourseFree\(course, "NGN"\)/);
const actions = read("app/(admin)/admin/(panel)/courses/actions.ts");
assert.match(actions, /Math\.round\(priceUsd \* 100\) \/ 100/);
assert.doesNotMatch(actions, /Math\.ceil\(priceUsd\) - 0\.01/);
const form = read("components/admin/course-settings-form.tsx");
assert.match(form, /name="price_usd" type="number" min=\{0\} step="0\.01"/);
const upload = read("lib/upload-public-asset.ts");
assert.match(upload, /url\.pathname\.startsWith\("\/api\/storage\/"\)/);
const nextConfig = read("next.config.mjs");
assert.match(nextConfig, /hostname: "www\.digitalskillx\.com"/);
assert.match(nextConfig, /hostname: "digitalskillx\.com"/);
const migration = read("db/migrations/0079_course_price_usd_cents.sql");
assert.match(migration, /courses_price_backup_20270102/);
assert.match(migration, /alter column price_usd type numeric\(10,2\)/);
assert.match(migration, /84f1bf64-209e-4b1a-adca-8fa40dd3a053/);

console.log("PASS dollar price cents, free rule, cover URLs");
