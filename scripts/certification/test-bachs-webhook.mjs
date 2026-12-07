#!/usr/bin/env node
/**
 * Bachs dual-gateway certification — offline.
 *
 * Covers the pure primitives (V2 HMAC signature verification with the 300s
 * replay window, legacy fallback, event-envelope parsing, event-id dedupe,
 * the major/minor amount-unit assumption), the CURRENCY ROUTING rules
 * (NGN → Paystack, USD → Bachs at the course's stored price_usd, mismatched
 * provider/currency pairs rejected, no NGN→USD conversion), the fulfilment
 * amount/currency guard, and the wiring contract: the webhook route
 * verifies before it parses and fulfils only through the shared
 * completePaidCheckout core; guest-checkout dispatches verification by
 * transaction provider; initialize records the routed currency on the
 * Bachs pending transaction and stores the checkout session id; migration
 * 0064 is additive.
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
  resolveGatewayRoute,
  amountCurrencyMatches,
  BACHS_USD_CURRENCY_OPTIONS,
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
    pricing: { currency: "USD", amount: 50 },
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
      rawBody: BODY.replace("Ada Nwosu", "Eve Attacker"),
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
      data: { id: "pay_1", reference: "bachs_x", checkout_id: "chk_9", status: "succeeded", amount: 50, currency: "USD" },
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

await test("amount units: ASSUMPTION pinned — API major units, storage minor units", () => {
  // $50 course (price_usd = 50, an independent stored price): the tx row
  // stores 5,000 cents and Bachs is sent 50. No NGN conversion anywhere.
  assert.equal(bachsMinorToMajor(5_000), 50);
  assert.equal(bachsMajorToMinor(50), 5_000);
  assert.equal(bachsMajorToMinor(15), 1_500);
  assert.equal(bachsMajorToMinor(50.25), 5_025);
  // Amount-mismatch guard math: a $5 payment must NOT match a $50 tx.
  assert.notEqual(bachsMajorToMinor(5), 5_000);
});

/* --------------------------- currency routing --------------------------- */

await test("routing: USD + configured Bachs → Bachs at exactly price_usd", () => {
  const route = resolveGatewayRoute({
    provider: "bachs",
    currency: "USD",
    priceUsd: 50,
    bachsConfigured: true,
  });
  assert.deepEqual(route, { ok: true, provider: "bachs", currency: "USD", amountMinor: 5_000 });
});

await test("routing: currency decides — USD with no provider named still routes to Bachs", () => {
  const route = resolveGatewayRoute({
    currency: "USD",
    priceUsd: 15,
    bachsConfigured: true,
  });
  assert.deepEqual(route, { ok: true, provider: "bachs", currency: "USD", amountMinor: 1_500 });
});

await test("routing: NGN defaults to Paystack, unchanged", () => {
  assert.deepEqual(
    resolveGatewayRoute({ currency: "NGN", priceUsd: 50, bachsConfigured: true }),
    { ok: true, provider: "paystack", currency: "NGN" },
  );
  assert.deepEqual(
    resolveGatewayRoute({ provider: "paystack", priceUsd: 0, bachsConfigured: false }),
    { ok: true, provider: "paystack", currency: "NGN" },
  );
});

await test("routing: provider=bachs with currency=NGN is rejected (400)", () => {
  const route = resolveGatewayRoute({
    provider: "bachs",
    currency: "NGN",
    priceUsd: 50,
    bachsConfigured: true,
  });
  assert.equal(route.ok, false);
  assert.equal(route.status, 400);
  assert.match(route.error, /USD/);
});

await test("routing: USD routed to Paystack is rejected (400)", () => {
  const route = resolveGatewayRoute({
    provider: "paystack",
    currency: "USD",
    priceUsd: 50,
    bachsConfigured: true,
  });
  assert.equal(route.ok, false);
  assert.equal(route.status, 400);
  assert.match(route.error, /Bachs/);
});

await test("routing: USD with price_usd = 0 (or missing) is rejected — no USD offer", () => {
  for (const priceUsd of [0, -5, NaN]) {
    const route = resolveGatewayRoute({
      currency: "USD",
      priceUsd,
      bachsConfigured: true,
    });
    assert.equal(route.ok, false, `priceUsd=${priceUsd}`);
    assert.equal(route.status, 400);
  }
});

await test("routing: USD with Bachs unconfigured → 503 pointing at Naira", () => {
  const route = resolveGatewayRoute({
    currency: "USD",
    priceUsd: 50,
    bachsConfigured: false,
  });
  assert.equal(route.ok, false);
  assert.equal(route.status, 503);
  assert.match(route.error, /pay in Naira/);
});

await test("routing: unknown provider rejected", () => {
  const route = resolveGatewayRoute({
    provider: "stripe",
    currency: "USD",
    priceUsd: 50,
    bachsConfigured: true,
  });
  assert.equal(route.ok, false);
  assert.equal(route.status, 400);
});

await test("routing: USD amount is price_usd verbatim, never an NGN conversion", () => {
  // ₦49,999 course priced $50 and ₦14,999 course priced $15: the charged
  // amounts are the stored dollar prices (5000 / 1500 cents). An FX-derived
  // amount (e.g. 49999 / 1500 ≈ $33) would fail these pins.
  assert.equal(
    resolveGatewayRoute({ currency: "USD", priceUsd: 50, bachsConfigured: true }).amountMinor,
    5_000,
  );
  assert.equal(
    resolveGatewayRoute({ currency: "USD", priceUsd: 15, bachsConfigured: true }).amountMinor,
    1_500,
  );
  assert.deepEqual([...BACHS_USD_CURRENCY_OPTIONS], ["USD_CARD"]);
});

/* ------------------------- fulfilment validation ------------------------ */

await test("fulfilment guard: exact USD amount + USD currency matches the tx row", () => {
  // Tx recorded at initialize: amount 5000 (cents), currency "USD".
  const tx = { txAmount: 5_000, txCurrency: "USD" };
  assert.equal(
    amountCurrencyMatches({ verifiedAmountMinor: bachsMajorToMinor(50), verifiedCurrency: "USD", ...tx }),
    true,
  );
  assert.equal(
    amountCurrencyMatches({ verifiedAmountMinor: bachsMajorToMinor(50), verifiedCurrency: "usd", ...tx }),
    true,
  );
});

await test("fulfilment guard: USD amount mismatch rejected", () => {
  const tx = { txAmount: 5_000, txCurrency: "USD" };
  assert.equal(
    amountCurrencyMatches({ verifiedAmountMinor: bachsMajorToMinor(5), verifiedCurrency: "USD", ...tx }),
    false,
  );
  assert.equal(
    amountCurrencyMatches({ verifiedAmountMinor: bachsMajorToMinor(5000), verifiedCurrency: "USD", ...tx }),
    false,
  );
});

await test("fulfilment guard: currency mismatch rejected (NGN verification vs USD tx)", () => {
  const tx = { txAmount: 5_000, txCurrency: "USD" };
  assert.equal(
    amountCurrencyMatches({ verifiedAmountMinor: 5_000, verifiedCurrency: "NGN", ...tx }),
    false,
  );
  // A verification that cannot state its currency never matches.
  assert.equal(
    amountCurrencyMatches({ verifiedAmountMinor: 5_000, verifiedCurrency: "", ...tx }),
    false,
  );
  assert.equal(
    amountCurrencyMatches({ verifiedAmountMinor: 5_000, verifiedCurrency: undefined, ...tx }),
    false,
  );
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
  // The amount/currency guard still runs after verification for both
  // providers, and it is the shared exact-match helper (USD + recorded
  // amount for Bachs rows, NGN + recorded amount for Paystack rows).
  const verifyIdx = gc.indexOf("txProvider === \"bachs\"");
  const guardIdx = gc.indexOf("amountCurrencyMatches({");
  assert.ok(guardIdx > verifyIdx);
  assert.match(gc, /txCurrency: tx\.currency/);
});

await test("initialize: currency routing creates the right pending tx per gateway", async () => {
  const route = await read("app/api/payments/initialize/route.ts");
  assert.match(route, /resolveGatewayRoute\(\{/);
  assert.match(route, /createBachsCheckoutSession\(/);
  assert.match(route, /bachs_checkout_id: session\.id/);
  assert.match(route, /activeProvider === "bachs" \? generateBachsReference\(\) : generateReference\(\)/);
  // The transaction row records the ROUTED currency (USD for Bachs).
  assert.match(route, /currency: chargeCurrency/);
  assert.match(route, /provider: activeProvider/);
  // Bachs sessions are USD-only, priced from the recorded tx amount.
  assert.match(route, /currency: "USD",/);
  assert.match(route, /if \(activeProvider === "paystack"\) await captureCheckoutAttempt/);
  // All pre-existing gates still run before provider dispatch.
  assert.ok(route.indexOf('enrollment_type !== "open"') < route.indexOf("resolveGatewayRoute({"));
  assert.ok(route.indexOf("resolveGatewayRoute({") < route.indexOf("await createBachsCheckoutSession({"));
  // No NGN→USD conversion may appear anywhere in the checkout path.
  assert.doesNotMatch(route, /price_ngn\s*\/|exchange|fxRate|usdRate/i);
});

await test("bachs client: USD sessions use the USD_CARD corridor", async () => {
  const client = await read("lib/payments/bachs.ts");
  assert.match(client, /currency_options: \[\.\.\.BACHS_USD_CURRENCY_OPTIONS\]/);
  assert.match(client, /currency: "USD";/);
  assert.doesNotMatch(client, /currency: "NGN";/);
});

await test("enroll button: currency choice, no same-currency provider choice", async () => {
  const btn = await read("components/marketplace/enroll-button.tsx");
  assert.doesNotMatch(btn, /Pay with \{p === "bachs"/);
  assert.doesNotMatch(btn, /role="radiogroup" aria-label="Payment method"/);
  assert.match(btn, /Dollar payment is not available right now — you can pay in Naira\./);
  assert.match(btn, /secure dollar card payment via Bachs/);
  assert.match(btn, /if \(checkoutCurrency === "USD"\) payload\.provider = "bachs";/);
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
