#!/usr/bin/env node
/**
 * Nestuge webhook certification — offline.
 *
 * Covers the pure primitives (HMAC signature verification against the raw
 * body, event-envelope parsing, the price gate) and the wiring contract:
 * the route verifies before it parses, only transaction.succeeded +
 * successful fulfils, and fulfilment reuses the proven account / enrolment /
 * monitored-email primitives and fires the CAPI Purchase at $19.99 USD with
 * the Nestuge txref as the reference (event_id).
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
  verifyNestugeSignature,
  parseNestugeEvent,
  nestugeAmountAcceptable,
  nestugeDbReference,
  NESTUGE_PRICE_USD,
} = await import(join(root, "lib/nestuge.ts"));

const SECRET = "whsec_test_secret_for_certification";
const BODY = JSON.stringify({
  id: "whd_abc123",
  type: "transaction.succeeded",
  created: "2026-12-06T18:40:11.000Z",
  data: {
    txref: "txn_9f8e7d6c",
    type: "registration",
    status: "successful",
    amount: 19.99,
    currency: "usd",
    customer: { name: "Ada Nwosu", email: "ADA@Example.com" },
    createdAt: "2026-12-06T18:40:09.000Z",
    resourceID: "pr_masterclass1",
    metadata: {},
  },
});
const sign = (body, secret = SECRET) =>
  "sha256=" + createHmac("sha256", secret).update(body, "utf8").digest("hex");

await test("N1. a correctly signed raw body verifies (with and without the sha256= prefix)", () => {
  assert.equal(verifyNestugeSignature(BODY, sign(BODY), SECRET), true);
  assert.equal(verifyNestugeSignature(BODY, sign(BODY).slice("sha256=".length), SECRET), true);
});

await test("N2. tampered body, wrong secret, missing and malformed signatures are rejected", () => {
  assert.equal(verifyNestugeSignature(BODY + " ", sign(BODY), SECRET), false);
  assert.equal(verifyNestugeSignature(BODY, sign(BODY, "whsec_other"), SECRET), false);
  assert.equal(verifyNestugeSignature(BODY, null, SECRET), false);
  assert.equal(verifyNestugeSignature(BODY, "sha256=not-hex", SECRET), false);
  assert.equal(verifyNestugeSignature(BODY, sign(BODY), ""), false);
});

await test("N3. the envelope parses into the transaction fields fulfilment needs", () => {
  const event = parseNestugeEvent(BODY);
  assert.equal(event.type, "transaction.succeeded");
  assert.equal(event.id, "whd_abc123");
  assert.equal(event.transaction.txref, "txn_9f8e7d6c");
  assert.equal(event.transaction.status, "successful");
  assert.equal(event.transaction.amount, 19.99);
  assert.equal(event.transaction.currency, "USD");
  assert.equal(event.transaction.customerName, "Ada Nwosu");
  assert.equal(event.transaction.customerEmail, "ada@example.com");
  assert.equal(event.transaction.resourceID, "pr_masterclass1");
});

await test("N4. non-JSON and typeless bodies do not parse", () => {
  assert.equal(parseNestugeEvent("not json"), null);
  assert.equal(parseNestugeEvent(JSON.stringify({ data: {} })), null);
  assert.equal(parseNestugeEvent(JSON.stringify([1, 2])), null);
});

await test("N5. the price gate: USD must be the $19.99 price; local currencies pass; junk fails", () => {
  assert.equal(NESTUGE_PRICE_USD, 19.99);
  assert.equal(nestugeAmountAcceptable(19.99, "USD"), true);
  assert.equal(nestugeAmountAcceptable(1999, "USD"), true);
  assert.equal(nestugeAmountAcceptable(20, "USD"), false);
  assert.equal(nestugeAmountAcceptable(14.99, "USD"), false);
  assert.equal(nestugeAmountAcceptable(0, "USD"), false);
  assert.equal(nestugeAmountAcceptable(310.5, "GHS"), true);
  assert.equal(nestugeAmountAcceptable(2580, "KES"), true);
  assert.equal(nestugeAmountAcceptable(-5, "KES"), false);
  assert.equal(nestugeAmountAcceptable(NaN, "USD"), false);
});

await test("N6. the DB reference is namespaced and recoverable", () => {
  assert.equal(nestugeDbReference("txn_9f8e7d6c"), "nestuge_txn_9f8e7d6c");
});

const route = await read("app/api/webhooks/nestuge/route.ts");
await test("N7. the route verifies the signature before parsing and gates on the success event", () => {
  const handler = route.slice(route.indexOf("export async function POST"));
  const verifyAt = handler.indexOf("verifyNestugeSignature");
  const parseAt = handler.indexOf("parseNestugeEvent");
  assert.ok(verifyAt > 0 && parseAt > verifyAt, "verify must run before parse");
  assert.ok(route.includes('runtimeEnv("NESTUGE_WEBHOOK_SECRET")'));
  assert.ok(route.includes('"transaction.succeeded"'));
  assert.ok(route.includes('"successful"'));
  assert.ok(route.includes("nestugeAmountAcceptable"));
  assert.ok(route.includes("fulfillNestugePurchase"));
  assert.ok(route.includes('status: 401'), "bad signatures get a 401");
});

const fulfillment = await read("lib/nestuge-fulfillment.ts");
await test("N8. fulfilment reuses the proven primitives and tracks $19.99 USD by txref", () => {
  assert.ok(fulfillment.includes("resolveOrCreateStudentForPurchase"), "account creation");
  assert.ok(fulfillment.includes("fulfillPurchase"), "enrolment");
  assert.ok(fulfillment.includes("sendPaystackCourseAccessEmail"), "monitored access email");
  assert.ok(fulfillment.includes("claimExternalPayment"), "idempotent claim");
  assert.ok(fulfillment.includes('runtimeEnv("NESTUGE_PRODUCT_ID")'), "product pin");
  assert.ok(fulfillment.includes("trackExternalPurchase"), "CAPI sender");
  assert.ok(fulfillment.includes("reference: params.txref"), "event reference is the txref");
  assert.ok(fulfillment.includes("expectedAmountNgn: NESTUGE_PRICE_USD"), "value 19.99");
  assert.ok(fulfillment.includes('currency: "USD"'), "currency USD");
  assert.ok(fulfillment.includes("purchase_tracking_sent_at"), "once-only marker");
});

console.log(`\n${passed} nestuge webhook tests passed`);
