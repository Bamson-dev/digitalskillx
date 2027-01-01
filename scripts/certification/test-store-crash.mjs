import assert from "node:assert";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

// Next Image throws in render for unconfigured remote hosts: guard exists
const img = read("components/marketplace/course-media-image.tsx");
assert(img.includes("safeCourseImageSrc"), "image host guard");
assert(img.includes('url.hostname.endsWith(".supabase.co")'), "supabase hosts allowed");
assert(!img.includes("src={src!}"), "raw src never passed to Image");

// Store: load guarded, per-product render prep guarded, friendly fallback
const store = read("app/(student)/store/page.tsx");
assert(store.includes('safeSection("store", "store"'), "store load guarded");
assert(store.includes("skipping bad product"), "bad product isolated");
assert(store.includes("Store is unavailable right now"), "friendly fallback");
assert(store.includes('href="/courses"'), "fallback links My Courses");

// All-student check script ships in the production image
assert(
  read("Dockerfile").includes(
    "COPY --from=build --chown=node:node /app/scripts/check-all-student-dashboards.mjs ./scripts/check-all-student-dashboards.mjs",
  ),
  "Dockerfile copies check-all-student-dashboards.mjs",
);
console.log("store crash tests passed");

// CI probe 2027-01-01: comment only, do not merge.
