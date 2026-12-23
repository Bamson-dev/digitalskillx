import assert from "node:assert/strict"; import { readFileSync } from "node:fs";
const lib = readFileSync("lib/private-enroll.ts","utf8");
assert.match(lib,/timingSafeEqual/); assert.match(lib,/Manual: private link/);
assert.match(lib,/SET MY PASSWORD AND START/); assert.match(lib,/GO TO MY COURSES/);
assert.match(lib,/60 grants an hour/); assert.doesNotMatch(lib,/ADMIN_ENROLL_TOKEN\s*=\s*["'][A-Za-z0-9]{20}/);
const page = readFileSync("app/enroll/[token]/page.tsx","utf8");
assert.match(page,/index: false/); assert.match(page,/notFound\(\)/);
// Published = visibility (legacy is_published hid AI Ad Agency Program)
assert.match(lib,/\.eq\("visibility", "published"\)/); assert.doesNotMatch(lib,/\.eq\("is_published"/);
// Already-enrolled repeat: no email, no duplicate Recent grant log
const alreadyBranch = lib.indexOf("if (!newlyTitles.length)");
assert.ok(alreadyBranch > -1 && alreadyBranch < lib.indexOf("await sendAccessEmail(admin, { studentId: result.studentId"));
assert.match(lib,/log: null, emailSent: false/);
const client = readFileSync("components/private-enroll-client.tsx","utf8");
assert.match(client,/Already had access to:/);
assert.match(client,/Access email resent to/);
assert.match(client,/Access undone for/);
assert.match(client,/onUndo\?\.\(\)/); // undo clears result heading via clearResult
console.log("PASS private enroll");
