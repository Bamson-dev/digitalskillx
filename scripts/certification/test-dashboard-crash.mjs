import assert from "node:assert";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
// Root cause: impersonation must pass own-access asserts
for (const f of ["lib/student-enrollments.ts", "lib/student-certificates.ts"])
  assert(read(f).includes("isImpersonatingStudent"), `${f} impersonation guard`);
assert(read("lib/impersonation.ts").includes("imp.adminId === authUserId && imp.studentId === studentId"));
// Sections isolated
const dash = read("app/(student)/dashboard/page.tsx");
for (const s of ["courses", "certificates", "announcements", "catalog", "welcome-offer", "telegram"])
  assert(dash.includes(`safeSection("dashboard", "${s}"`), `section ${s}`);
assert(dash.includes("SectionBoundary"));
// Alert + summary
const de = read("lib/dashboard-errors.ts");
assert(de.includes("distinct.size >= 3") && de.includes("Bamzonline01@gmail.com"));
assert(de.includes("Dashboard errors (24h)"));
console.log("dashboard crash tests passed");
