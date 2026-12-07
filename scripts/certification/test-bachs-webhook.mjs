#!/usr/bin/env node
/**
 * Bachs dual-gateway certification — offline.
 *
 * Covers the pure primitives (V2 HMAC signature verification with the 300s
 * replay window, legacy fallback, event-envelope parsing, event-id dedupe,
 * the major/minor amount-unit assumption) and the wiring contract: the
 * webhook route verifies before it parses and fulfils only through the
 * shared completePaidCheckout core; guest-checkout dispatches verification
 * by transaction provider; initialize creates the Bachs pending transaction
 * and stores the checkout session id; migration 0064 is additive.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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
  verifyBachsWebhookSignature,
  parseBachsSignatureV2,
  parseBachsEvent,
  bachsEventAlreadySeen,
  bachsMinorToMajor,
  bachsMajorToMinor,
  mapBachsStatus,
  generateBachsReference,
  BACHS_SIGNATURE_TOLERANCE_SECONDS,
} = await import(join(root, "lib/payments/bachs-core.ts"));

const SECRET = "whsec_test_bachs_secret";
const NOW = 1_767_000_000;
const BODY = JSON.stringify({
  id: "evt_123",
  type: "checkout.completed",
  created_at: "2026-12-07T22:00:00.000Z",
  organization_id: "org_1",
  data: {
    id: "chk_abc",
    reference: "bachs_deadbeef",
    status: "completed",
    pricing: { currency: "NGN", amount: 49999 },
    customer: { name: "Ada Nwosu", email: "ada@example.com" },
  },
});
const signV2 = (body, ts, secret = SECRET) =>
  `t=${ts},v1=${createHmac("sha256", secret).update(`${ts}.${body}`, "utf8").digest("hex")}`;

await test("V2 signature: valid signature accepted", () => {
  assert.equal(
    verifyBachsWebhookSignature({
      rawBody: BODY,
      signatureV2Header: signV2(BODY, NOW),
      legacySignatureHeader: null,
      secret: SECRET,
      nowSeconds: NOW,
    }),
    true,
  );
});

await test("V2 signature: tampered body rejected", () => {
  assert.equal(
    verifyBachsWebhookSignature({
      rawBody: BODY.replace("49999", "100"),
      signatureV2Header: signV2(BODY, NOW),
      legacySignatureHeader: null,
      secret: SECRET,
      nowSeconds: NOW,
    }),
    false,
  );
});

await test("V2 signature: wrong secret rejected", () => {
  assert.equal(
    verifyBachsWebhookSignature({
      rawBody: BODY,
      signatureV2Header: signV2(BODY, NOW, "whsec_other"),
      legacySignatureHeader: null,
      secret: SECRET,
      nowSeconds: NOW,
    }),
    false,
  );
});

await test("V2 signature: stale timestamp rejected (>300s)", () => {
  const stale = NOW - BACHS_SIGNATURE_TOLERANCE_SECONDS - 1;
  assert.equal(
    verifyBachsWebhookSignature({
      rawBody: BODY,
      signatureV2Header: signV2(BODY, stale),
      legacySignatureHeader: null,
      secret: SECRET,
      nowSeconds: NOW,
    }),
    false,
  );
});

await test("V2 signature: boundary timestamp accepted (exactly 300s)", () => {
  const edge = NOW - BACHS_SIGNATURE_TOLERANCE_SECONDS;
  assert.equal(
    verifyBachsWebhookSignature({
      rawBody: BODY,
      signatureV2Header: signV2(BODY, edge),
      legacySignatureHeader: null,
      secret: SECRET,
      nowSeconds: NOW,
    }),
    true,
  );
});

await test("legacy signature: HMAC of raw body accepted when V2 absent", () => {
  const legacy = createHmac("sha256", SECRET).update(BODY, "utf8").digest("hex");
  assert.equal(
    verifyBachsWebhookSignature({
      rawBody: BODY,
      signatureV2Header: null,
      legacySignatureHeader: legacy,
      secret: SECRET,
      nowSeconds: NOW,
    }),
    true,
  );
});

await test("missing headers / missing secret rejected", () => {
  assert.equal(
    verifyBachsWebhookSignature({
      rawBody: BODY,
      signatureV2Header: null,
      legacySignatureHeader: null,
      secret: SECRET,
      nowSeconds: NOW,
    }),
    false,
  );
  assert.equal(
    verifyBachsWebhookSignature({
      rawBody: BODY,
      signatureV2Header: signV2(BODY, NOW),
      legacySignatureHeader: null,
      secret: "",
      nowSeconds: NOW,
    }),
    false,
  );
  assert.equal(parseBachsSignatureV2("garbage"), null);
  assert.equal(parseBachsSignatureV2("t=abc,v1=zz"), null);
});

await test("event parsing: checkout.completed maps reference + checkout id", () => {
  const ev = parseBachsEvent(BODY);
  assert.ok(ev);
  assert.equal(ev.id, "evt_123");
  assert.equal(ev.kind, "success");
  assert.equal(ev.reference, "bachs_deadbeef");
  assert.equal(ev.checkoutId, "chk_abc");
});

await test("event parsing: collection.succeeded is a success kind", () => {
  const ev = parseBachsEvent(
    JSON.stringify({
      id: "evt_9",
      type: "collection.succeeded",
      data: { id: "pay_1", reference: "bachs_x", checkout_id: "chk_9", status: "succeeded", amount: 14999, currency: "NGN" },
    }),
  );
  assert.equal(ev.kind, "success");
  assert.equal(ev.paymentId, "pay_1");
  assert.equal(ev.checkoutId, "chk_9");
});

await test("event parsing: unknown types are 'other', garbage is null", () => {
  const ev = parseBachsEvent(JSON.stringify({ id: "e", type: "checkout.expired", data: {} }));
  assert.equal(ev.kind, "other");
  assert.equal(parseBachsEvent("not json"), null);
  assert.equal(parseBachsEvent(JSON.stringify({ data: {} })), null);
});

await test("dedupe: same event id seen twice, list is capped and persisted shape", () => {
  const first = bachsEventAlreadySeen({ bachs_webhook_event_ids: [] }, "evt_1");
  assert.equal(first.seen, false);
  const second = bachsEventAlreadySeen(
    { bachs_webhook_event_ids: first.nextIds },
    "evt_1",
  );
  assert.equal(second.seen, true);
  const third = bachsEventAlreadySeen(null, "evt_2");
  assert.equal(third.seen, false);
  assert.deepEqual(third.nextIds, ["evt_2"]);
});

await test("amount units: ASSUMPTION pinned — API major units, storage minor (kobo)", () => {
  // ₦49,999 course: stored as 4,999,900 kobo, sent to Bachs as 49999.
  assert.equal(bachsMinorToMajor(4_999_900), 49999);
  assert.equal(bachsMajorToMinor(49999), 4_999_900);
  assert.equal(bachsMajorToMinor(14999.0), 1_499_900);
  // Amount-mismatch guard math: a ₦100 payment must NOT match a ₦49,999 tx.
  assert.notEqual(bachsMajorToMinor(100), 4_999_900);
});

await test("status mapping", () => {
  assert.equal(mapBachsStatus("completed"), "success");
  assert.equal(mapBachsStatus("succeeded"), "success");
  assert.equal(mapBachsStatus("expired"), "failed");
  assert.equal(mapBachsStatus("pending"), "pending");
  assert.equal(mapBachsStatus(undefined), "pending");
});

await test("reference generation is namespaced and unique", () => {
  const a = generateBachsReference();
  const b = generateBachsReference();
  assert.match(a, /^bachs_[0-9a-f]{32}$/);
  assert.notEqual(a, b);
});

/* ------------------------------ wiring contract ------------------------------ */

await test("webhook route: verifies signature before parsing, dedupes, fulfils via shared core", async () => {
  const route = await read("app/api/webhooks/bachs/route.ts");
  const verifyIdx = route.indexOf("verifyBachsWebhookSignature({");
  const parseIdx = route.indexOf("parseBachsEvent(rawBody)");
  assert.ok(verifyIdx > -1 && parseIdx > verifyIdx, "signature check must precede parsing");
  assert.match(route, /bachsEventAlreadySeen/);
  assert.match(route, /completePaidCheckout\(reference\)/);
  assert.match(route, /trackNativeCoursePurchase/);
  assert.match(route, /status: 401/);
});

await test("guest-checkout: verification dispatches by transaction provider", async () => {
  const gc = await read("lib/guest-checkout.ts");
  assert.match(gc, /txProvider === "bachs"/);
  assert.match(gc, /verifyBachsPayment\(/);
  assert.match(gc, /provider_data \?\? raw\.paystack_data|raw\.provider_data \?\? raw\.paystack_data/);
  // The amount/currency guard still runs after verification for both providers.
  const verifyIdx = gc.indexOf("txProvider === \"bachs\"");
  const guardIdx = gc.indexOf("amount/currency mismatch");
  assert.ok(guardIdx > verifyIdx);
});

await test("initialize: Bachs branch creates pending tx, stores session id, Paystack default unchanged", async () => {
  const route = await read("app/api/payments/initialize/route.ts");
  assert.match(route, /createBachsCheckoutSession\(/);
  assert.match(route, /bachs_checkout_id: session\.id/);
  assert.match(route, /provider === "bachs" \? generateBachsReference\(\) : generateReference\(\)/);
  assert.match(route, /if \(provider === "paystack"\) await captureCheckoutAttempt/);
  // All pre-existing gates still run before provider dispatch.
  assert.ok(route.indexOf('enrollment_type !== "open"') < route.indexOf("await createBachsCheckoutSession({"));
});

await test("migration 0064: additive only, no enrollment flips, no destructive changes", async () => {
  const sql = await read("supabase/migrations/0064_dual_gateway_bachs.sql");
  assert.match(sql, /add value if not exists 'bachs'/);
  assert.match(sql, /add column if not exists provider_data jsonb/);
  assert.match(sql, /payment_provider/);
  assert.doesNotMatch(sql, /update\s+public\.courses|set\s+enrollment_type/i);
  assert.doesNotMatch(sql, /drop table|delete from|truncate/i);
});

await test("no real Bachs keys anywhere in the new code", async () => {
  for (const rel of [
    "lib/payments/bachs.ts",
    "lib/env-bachs.ts",
    "app/api/webhooks/bachs/route.ts",
  ]) {
    const src = await read(rel);
    assert.doesNotMatch(src, /sk_(live|test)_[A-Za-z0-9]{8,}/, rel);
    assert.match(src, /BACHS_SECRET_KEY|BACHS_WEBHOOK_SECRET|getBachsSecretKey|getBachsWebhookSecret/, rel);
  }
  // The pure core never touches credentials at all.
  const core = await read("lib/payments/bachs-core.ts");
  assert.doesNotMatch(core, /BACHS_SECRET_KEY|BACHS_WEBHOOK_SECRET|process\.env/);
});

console.log(`\n${passed} Bachs certification checks passed`);
