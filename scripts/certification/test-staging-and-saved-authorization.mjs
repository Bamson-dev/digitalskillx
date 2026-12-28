#!/usr/bin/env node
/**
 * Tasks 14 (staging config) + 15 (webhook saved card authorizations).
 *
 * - Reusable card authorization from a verified successful payment is
 *   saved (idempotent upsert keyed by student).
 * - Non-reusable, bank transfer and USSD authorizations are skipped.
 * - One-click charging stays OFF by default even with a saved card.
 * - Staging (APP_ENV / NEXT_PUBLIC_APP_ENV / staging hostname) or empty
 *   Paystack keys: checkout shows exactly "Payments are off on staging"
 *   and cannot charge; all email redirects only to the staging inbox.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFile(join(root, rel), "utf8");

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok  ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const {
  captureSavedAuthorizationWithDeps,
  decideSavedAuthorization,
} = await import("@/lib/funnel/saved-authorization");
const {
  STAGING_PAYMENTS_OFF_MESSAGE,
  STAGING_EMAIL_RECIPIENT,
  isStagingEnvironment,
  isStagingHostname,
  paymentsOffOnStaging,
  redirectRecipientsForStaging,
} = await import("@/lib/staging-guard");

function harness(verified) {
  const upserts = [];
  const logs = [];
  return {
    upserts,
    logs,
    deps: {
      reference: "dsx_test_ref",
      studentId: "student-1",
      email: "Buyer@Example.com",
      verify: async () => verified,
      upsert: async (row) => {
        upserts.push(row);
        return { error: null };
      },
      log: (level, outcome, meta) => logs.push({ level, outcome, meta }),
      now: new Date("2026-12-28T10:00:00Z"),
    },
  };
}

const reusableCard = {
  status: "success",
  authorization: {
    authorization_code: "AUTH_test_code",
    last4: "4081",
    reusable: true,
    channel: "card",
  },
};

await test("reusable card authorization is saved idempotently per student", async () => {
  const h = harness(reusableCard);
  const first = await captureSavedAuthorizationWithDeps(h.deps);
  const second = await captureSavedAuthorizationWithDeps(h.deps);
  assert.equal(first.outcome, "saved");
  assert.equal(second.outcome, "saved");
  assert.equal(first.reusable, true);
  assert.equal(first.last4, "4081");
  assert.equal(h.upserts.length, 2);
  // Same student key both times: the DB upsert on student_id converges.
  assert.equal(h.upserts[0].student_id, "student-1");
  assert.equal(h.upserts[1].student_id, "student-1");
  assert.equal(h.upserts[0].email, "buyer@example.com");
  assert.equal(h.upserts[0].reusable, true);
  assert.equal(h.upserts[0].channel, "card");
});

await test("non-reusable authorization is skipped", async () => {
  const h = harness({
    status: "success",
    authorization: { authorization_code: "AUTH_x", last4: "4081", reusable: false, channel: "card" },
  });
  const result = await captureSavedAuthorizationWithDeps(h.deps);
  assert.equal(result.outcome, "skipped_not_reusable");
  assert.equal(result.reusable, false);
  assert.equal(h.upserts.length, 0);
});

await test("bank transfer and USSD are skipped even if marked reusable", async () => {
  for (const channel of ["bank_transfer", "ussd", "bank", "qr"]) {
    const h = harness({
      status: "success",
      authorization: { authorization_code: "AUTH_x", last4: "1234", reusable: true, channel },
    });
    const result = await captureSavedAuthorizationWithDeps(h.deps);
    assert.equal(result.outcome, "skipped_channel", channel);
    assert.equal(result.last4, null, channel);
    assert.equal(h.upserts.length, 0, channel);
  }
});

await test("unverified or unsuccessful payments never save", async () => {
  for (const verified of [null, { status: "failed", authorization: reusableCard.authorization }, { status: "abandoned", authorization: reusableCard.authorization }]) {
    const h = harness(verified);
    const result = await captureSavedAuthorizationWithDeps(h.deps);
    assert.equal(result.outcome, "skipped_not_success");
    assert.equal(h.upserts.length, 0);
  }
  const noStudent = decideSavedAuthorization({
    verified: reusableCard,
    studentId: null,
    email: "buyer@example.com",
  });
  assert.equal(noStudent.outcome, "skipped_no_student");
  assert.equal(noStudent.row, null);
});

await test("capture logs outcomes without card data or secrets", async () => {
  const h = harness(reusableCard);
  await captureSavedAuthorizationWithDeps(h.deps);
  const serialized = JSON.stringify(h.logs);
  assert.equal(serialized.includes("AUTH_test_code"), false);
  assert.equal(serialized.includes("4081"), false);
  assert.equal(serialized.includes("buyer@example.com"), false);
  assert.deepEqual(h.logs[0].meta, { reference: "dsx_test_ref", channel: "card" });
});

await test("upsert failure is logged as error, never reported saved", async () => {
  const h = harness(reusableCard);
  h.deps.upsert = async () => ({ error: { message: "db down" } });
  const result = await captureSavedAuthorizationWithDeps(h.deps);
  assert.equal(result.outcome, "error");
  assert.equal(result.reusable, false);
  assert.equal(h.logs.at(-1).level, "error");
});

await test("one-click stays OFF by default with a saved reusable card", async () => {
  // Default setting is OFF: a saved card alone never allows a charge.
  const core = await read("lib/funnel/core.ts");
  assert.match(
    core,
    /export function oneClickAllowed\(args: \{\s*settingEnabled: boolean;\s*hasReusableAuthorization: boolean;\s*\}\): boolean \{\s*return args\.settingEnabled && args\.hasReusableAuthorization;\s*\}/,
  );
  const server = await read("lib/funnel/server.ts");
  assert.match(server, /oneClickEnabled: Boolean\(data\?\.one_click_enabled\)/);
  assert.match(server, /FUNNEL_ONE_CLICK_TEST_MODE_PASSED/);
  // Capture path must not flip the setting or charge.
  const capture = await read("lib/funnel/saved-authorization.ts");
  assert.equal(capture.includes("one_click_enabled"), false);
  assert.equal(capture.includes("chargeAuthorization"), false);
});

await test("native webhook paths capture after verified fulfilment", async () => {
  const route = await read("app/api/webhooks/paystack/route.ts");
  // External path + native already-fulfilled + native fresh fulfilment.
  assert.ok((route.match(/captureSavedAuthorization\(/g) ?? []).length >= 1);
  assert.ok((route.match(/captureNativeSavedAuthorization\(/g) ?? []).length >= 3);
  assert.match(route, /completePaidCheckout\(reference\)/);
  const server = await read("lib/funnel/server.ts");
  assert.match(server, /verify: \(ref\) => verifyTransaction\(ref\)/);
  assert.match(server, /onConflict: "student_id"/);
  assert.match(server, /secureLog\(level, "funnel\/saved-authorization"/);
});

await test("staging detection: env vars and staging hostname", () => {
  assert.equal(isStagingEnvironment({ appEnv: "staging" }), true);
  assert.equal(isStagingEnvironment({ publicAppEnv: "Staging" }), true);
  assert.equal(isStagingEnvironment({ hostname: "staging.digitalskillx.com" }), true);
  assert.equal(isStagingEnvironment({ hostname: "api.staging.digitalskillx.com" }), true);
  assert.equal(isStagingEnvironment({ siteUrl: "https://staging.digitalskillx.com" }), true);
  assert.equal(isStagingEnvironment({ appEnv: "production", hostname: "www.digitalskillx.com" }), false);
  assert.equal(isStagingEnvironment({}), false);
  assert.equal(isStagingHostname("digitalskillx.com"), false);
  assert.equal(isStagingHostname("notstaging.digitalskillx.com"), false);
});

await test("payments off on staging or empty Paystack keys, exact message", async () => {
  assert.equal(STAGING_PAYMENTS_OFF_MESSAGE, "Payments are off on staging");
  assert.equal(paymentsOffOnStaging({ staging: true, paystackKeysConfigured: true }), true);
  assert.equal(paymentsOffOnStaging({ staging: false, paystackKeysConfigured: false }), true);
  assert.equal(paymentsOffOnStaging({ staging: false, paystackKeysConfigured: true }), false);

  // Charge entry points enforce it server-side.
  const paystack = await read("lib/paystack.ts");
  assert.match(paystack, /chargeSecretKey/);
  assert.ok((paystack.match(/await chargeSecretKey\(supabase\)/g) ?? []).length >= 2);
  const bachs = await read("lib/payments/bachs.ts");
  assert.match(bachs, /assertNotStagingForCharge\(\)/);
  for (const rel of [
    "lib/funnel/server.ts",
    "lib/commerce-checkout-initialize.ts",
    "lib/learn-certificate-checkout.ts",
    "app/api/payments/initialize/route.ts",
  ]) {
    const src = await read(rel);
    assert.match(src, /STAGING_PAYMENTS_OFF_MESSAGE/, rel);
    assert.match(src, /isStagingServer\(\)/, rel);
  }
  // Checkout page shows exactly the message and disables pay.
  const page = await read("app/funnel/checkout/page.tsx");
  assert.match(page, /paymentsOff=\{paymentsOff\}/);
  const client = await read("components/funnel/funnel-client.tsx");
  assert.match(client, /STAGING_PAYMENTS_OFF_MESSAGE/);
  assert.match(client, /disabled=\{busy \|\| props\.paymentsOff\}/);
});

await test("staging email redirects only to the staging inbox", async () => {
  assert.equal(STAGING_EMAIL_RECIPIENT, "Bamzonline01+staging@gmail.com");
  assert.deepEqual(redirectRecipientsForStaging("student@example.com", true), [
    "Bamzonline01+staging@gmail.com",
  ]);
  assert.deepEqual(
    redirectRecipientsForStaging(["a@example.com", "b@example.com"], true),
    ["Bamzonline01+staging@gmail.com"],
  );
  assert.deepEqual(redirectRecipientsForStaging(["a@example.com"], false), ["a@example.com"]);

  // Central guard: sendEmail and the lowest Resend layer both redirect.
  const index = await read("lib/email/index.ts");
  assert.match(index, /isStagingServer\(\)/);
  assert.match(index, /redirectRecipientsForStaging\(params\.to, true\)/);
  const provider = await read("lib/email/providers/resend.ts");
  assert.match(provider, /redirectRecipientsForStaging\(params\.to, true\)/);
  // Broadcasts cannot be redirected, so staging blocks them.
  const broadcasts = await read("app/api/admin/agency-reformat/route.ts");
  assert.match(broadcasts, /Broadcasts are off on staging/);
});

console.log(`PASS: staging + saved authorization (${passed} tests)`);
if (process.exitCode) process.exit(process.exitCode);
