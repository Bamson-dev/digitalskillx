import assert from "node:assert/strict"; import { readFileSync } from "node:fs";
const lib = readFileSync("lib/private-enroll.ts","utf8");
assert.match(lib,/timingSafeEqual/);
assert.match(lib,/60 grants an hour/); assert.doesNotMatch(lib,/ADMIN_ENROLL_TOKEN\s*=\s*["'][A-Za-z0-9]{20}/);
// Same backend function as admin add-student; no own account creation/email
assert.match(lib,/createStudentAccountAndEnroll/);
assert.doesNotMatch(lib,/auth\.admin\.createUser/);
assert.doesNotMatch(lib,/private_enroll_password_tokens|SET MY PASSWORD/);
assert.doesNotMatch(lib,/enrollStudent\(/);
const onboarding = readFileSync("lib/admin-student-onboarding.ts","utf8");
assert.match(onboarding,/export async function createStudentAccountAndEnroll/);
assert.match(onboarding,/sendStudentWelcomeEmail/);
assert.match(onboarding,/grantCourseAccessToStudent/);
const adminAction = readFileSync("app/(admin)/admin/(panel)/students/actions.ts","utf8");
assert.match(adminAction,/createStudentAccountAndEnroll/);
assert.doesNotMatch(adminAction,/auth\.admin\.createUser/);
// Name required server + client
assert.match(lib,/Student name is required/);
const page = readFileSync("app/enroll/[token]/page.tsx","utf8");
assert.match(page,/index: false/); assert.match(page,/notFound\(\)/);
assert.match(page,/force-dynamic/); // course list live from DB every open
// Published/draft = visibility (legacy is_published hid AI Ad Agency Program).
// Draft paid courses appear only in this secret-link list so a hidden course
// can be granted before launch; draft stays hidden everywhere public.
assert.match(lib,/\.in\("visibility", \["published", "draft"\]\)/); assert.doesNotMatch(lib,/\.eq\("is_published"/);
// Already-enrolled repeat: no duplicate Recent grant log
assert.match(lib,/if \(!newlyTitles\.length\)/);
assert.match(lib,/log: null, emailSent: false/);
const client = readFileSync("components/private-enroll-client.tsx","utf8");
assert.match(client,/Already had access to:/);
assert.match(client,/Access email resent to/);
assert.match(client,/Access undone for/);
assert.match(client,/onUndo\?\.\(\)/);
assert.match(client,/!name\.trim\(\)/); // name required before submit
assert.match(client,/suggestEmailFix/); // typo check kept
assert.match(client,/\(Draft\)/); // draft courses labelled in the private list
console.log("PASS private enroll");
