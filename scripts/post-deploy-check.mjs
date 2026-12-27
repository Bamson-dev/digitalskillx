// Post-deploy automatic checks. Usage:
// BASE_URL=https://www.digitalskillx.com EXPECTED_COMMIT=<sha> \
// TEST_COOKIE='<signed-in test student cookie>' SALES_SLUGS=slug1,slug2,slug3 \
// CHECKOUT_PRODUCT=course:<id> LESSON_PATH=/lessons/<id> \
// RESEND_API_KEY=... node scripts/post-deploy-check.mjs
// On any error page: emails Bamzonline01@gmail.com, runs ROLLBACK_COMMAND
// if set (Coolify redeploy of previous commit), exits 1.
import { execSync } from "node:child_process";

const base = (process.env.BASE_URL || "https://www.digitalskillx.com").replace(/\/$/, "");
const cookie = process.env.TEST_COOKIE || "";
const failures = [];

async function check(name, path, { auth = false, mustInclude = [] } = {}) {
  try {
    const res = await fetch(base + path, {
      redirect: "follow",
      headers: auth && cookie ? { cookie } : {},
    });
    const text = await res.text();
    const bad =
      res.status >= 500 ||
      /Something went wrong|This page failed to load|Application error/i.test(text) ||
      mustInclude.some((m) => !text.includes(m));
    console.log(`${bad ? "FAIL" : "PASS"} ${name} ${path} ${res.status}`);
    if (bad) failures.push(`${name} ${path} status ${res.status}`);
    return text;
  } catch (e) {
    console.log(`FAIL ${name} ${path} ${e.message}`);
    failures.push(`${name} ${path} ${e.message}`);
    return "";
  }
}

const health = await check("health", "/api/health");
if (process.env.EXPECTED_COMMIT) {
  const commit = JSON.parse(health || "{}").commit || "";
  const ok = commit.startsWith(process.env.EXPECTED_COMMIT.slice(0, 7));
  console.log(`${ok ? "PASS" : "FAIL"} deployed commit ${commit} expected ${process.env.EXPECTED_COMMIT}`);
  if (!ok) failures.push(`deployed commit ${commit} != ${process.env.EXPECTED_COMMIT}`);
}

await check("dashboard", "/dashboard", { auth: true });
await check("store", "/store", { auth: true });
await check("my-courses", "/courses", { auth: true });
if (process.env.LESSON_PATH) await check("lesson", process.env.LESSON_PATH, { auth: true });
for (const slug of (process.env.SALES_SLUGS || "").split(",").filter(Boolean))
  await check("sales", `/p/${slug}`, { auth: true });
if (process.env.CHECKOUT_PRODUCT)
  await check("checkout", `/funnel/checkout?product=${encodeURIComponent(process.env.CHECKOUT_PRODUCT)}&surface=store`, { auth: true });
await check("visitor-home", "/");

if (failures.length) {
  const body = `Post-deploy checks failed on ${base}:\n${failures.join("\n")}`;
  console.error(body);
  if (process.env.RESEND_API_KEY) {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: "DigitalSkillX <courses@digitalskillx.com>",
        to: ["Bamzonline01@gmail.com"],
        subject: "DigitalSkillX post-deploy check FAILED",
        text: body,
      }),
    }).catch((e) => console.error("alert email failed", e.message));
  }
  if (process.env.ROLLBACK_COMMAND) {
    console.error("Running rollback:", process.env.ROLLBACK_COMMAND);
    try { execSync(process.env.ROLLBACK_COMMAND, { stdio: "inherit" }); }
    catch (e) { console.error("rollback failed", e.message); }
  }
  process.exit(1);
}
console.log("post-deploy-check: ALL PASS");
