import assert from "node:assert/strict"; import { readFileSync } from "node:fs";
const lib = readFileSync("lib/private-enroll.ts","utf8");
assert.match(lib,/timingSafeEqual/); assert.match(lib,/Manual: private link/);
assert.match(lib,/SET MY PASSWORD AND START/); assert.match(lib,/GO TO MY COURSES/);
assert.match(lib,/60 grants an hour/); assert.doesNotMatch(lib,/ADMIN_ENROLL_TOKEN\s*=\s*["'][A-Za-z0-9]{20}/);
const page = readFileSync("app/enroll/[token]/page.tsx","utf8");
assert.match(page,/index: false/); assert.match(page,/notFound\(\)/);
console.log("PASS private enroll");
