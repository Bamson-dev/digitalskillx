import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Regression: a Draft (or archived) course must never render on the public
// /course/[id] page, in metadata, or be buyable. Admin preview and enrolled
// student playback (/courses/[id]) stay as they are.
const page = readFileSync("app/(marketplace)/course/[id]/page.tsx", "utf8");
const lib = readFileSync("lib/published-courses.ts", "utf8");
const pay = readFileSync("app/api/payments/initialize/route.ts", "utf8");
const sitemap = readFileSync("app/sitemap.ts", "utf8");
const funnel = readFileSync("lib/funnel/server.ts", "utf8");

// Public page + metadata go through the published-only helper.
assert.match(page, /fetchPublishedCourseById/);
assert.match(page, /courseSelect =[\s\S]*?"id, visibility,/);
// Explicit guard: non-admin + non-published => 404 (draft and archived alike).
assert.match(page, /!isAdmin && course\.visibility !== "published"\)\) notFound\(\)/);
// Metadata for a missing/draft course leaks nothing and is noindex.
assert.match(page, /if \(!course\) return \{ title: "Course", robots: \{ index: false, follow: false \} \}/);
// Admin preview path unchanged (admins may preview their own draft).
assert.match(page, /if \(isAdmin\) \{/);

// Helper: query filter plus post-check, visibility always selected.
assert.match(lib, /\.eq\("visibility", "published"\)/);
assert.match(lib, /function withVisibility/);
assert.match(lib, /if \(!isPublishedRow\(row\)\) return null;/);
assert.match(lib, /if \(!isPublishedRow\(fallbackRow\)\) return null;/);

// Buy path: payment init rejects non-published and manual-enrolment courses.
assert.match(pay, /course\.visibility !== "published"/);
assert.match(pay, /Course not available for enrollment\./);
assert.match(pay, /course\.enrollment_type !== "open"/);

// Discovery surfaces stay published-only.
assert.match(sitemap, /\.eq\("visibility", "published"\)/);
assert.match(funnel, /\.eq\("visibility", "published"\)/);

console.log("PASS draft course public page guard");
