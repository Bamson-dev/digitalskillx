// Regression: TypeError (0,y.eb) is not a function on /p/[slug], /store,
// /funnel/checkout. Cause: formatNgn was defined in a "use client" module
// (components/funnel/funnel-client.tsx) and called from server components.
// Next replaces such imports with a client reference, not a function.
// Guard: no server page may import formatNgn from a client module, and the
// funnel email scheduler spawned by start.mjs must ship in the image.
import { readFileSync } from "node:fs";
import assert from "node:assert";

const serverPages = [
  "app/p/[slug]/page.tsx",
  "app/(student)/store/page.tsx",
  "app/funnel/checkout/page.tsx",
  "app/funnel/after/page.tsx",
];
for (const page of serverPages) {
  const src = readFileSync(page, "utf8");
  assert.ok(!src.startsWith('"use client"'), `${page} expected server component`);
  assert.ok(
    !/import\s*\{[^}]*\bformatNgn\b[^}]*\}\s*from\s*"@\/components\/funnel\/funnel-client"/.test(src),
    `${page} imports formatNgn from client module (crashes at runtime)`,
  );
  assert.ok(
    /import\s*\{[^}]*\bformatNgn\b[^}]*\}\s*from\s*"@\/lib\/funnel\/core"/.test(src),
    `${page} must import formatNgn from lib/funnel/core`,
  );
}

const client = readFileSync("components/funnel/funnel-client.tsx", "utf8");
assert.ok(client.startsWith('"use client"'));
assert.ok(!/export function formatNgn/.test(client), "client module must not define/export formatNgn");

const dockerfile = readFileSync("Dockerfile", "utf8");
assert.ok(
  dockerfile.includes("scripts/funnel-email-scheduler.mjs"),
  "Dockerfile must copy funnel-email-scheduler.mjs (start.mjs spawns it)",
);

for (const [file, needle] of [
  ["app/(student)/store/page.tsx", "PlainProductList"],
  ["app/p/[slug]/page.tsx", "PlainProductList"],
  ["app/funnel/checkout/page.tsx", "PlainProductList"],
  ["lib/funnel/server.ts", "sanitizeProducts"],
  ["Dockerfile", "post-deploy-check.mjs"],
]) assert.ok(readFileSync(file, "utf8").includes(needle), `${file} missing ${needle}`);
console.log("test-sales-checkout-store-crash: PASS");
