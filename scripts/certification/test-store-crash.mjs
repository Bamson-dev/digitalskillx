import assert from "node:assert";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

// Next Image throws in render for unconfigured remote hosts: guard exists
const img = read("components/marketplace/course-media-image.tsx");
assert(img.includes("safeCourseImageSrc"), "image host guard");
assert(img.includes('url.hostname.endsWith(".supabase.co")'), "supabase hosts allowed");
assert(!img.includes("src={src!}"), "raw src never passed to Image");

// Uploaded covers live under /api/storage/... and the production Next
// image optimizer 400s on them, which dropped every uploaded cover to
// the plain placeholder panel. Storage covers must bypass the optimizer
// (like the admin preview and course hero already do). Covers must show.
assert(img.includes("shouldBypassCourseImageOptimizer"), "storage cover optimizer bypass exists");
assert(img.includes('pathname.startsWith("/api/storage/")'), "bypass scoped to own storage route");
assert(img.includes("unoptimized={bypassOptimizer}"), "bypass applied to Image");
assert(img.includes("setFailed(false)"), "failed state resets when cover src changes");
// Free-form frames must show the full cover, not crop it.
assert(img.includes('aspect === "none" ? "contain" : "cover"'), "full cover visible in free-form frames");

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
