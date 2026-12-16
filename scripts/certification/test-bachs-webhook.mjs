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
  BACHS_USD_PAYMENT_METHOD_TYPES,
  bachsUsdPaymentMethodTypes,
  parseBachsAmountMinor,
  classifyBachsExternalAmount,
  parseBachsCheckoutCreateResponse,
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
  assert.equal(ev.kind, "expired");
  const other = parseBachsEvent(JSON.stringify({ id: "e2", type: "refund.paid", data: {} }));
  assert.equal(other.kind, "other");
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
  // Corridors live in payment_method_types (docs.bachs.io): USD card +
  // one Mobile Money corridor per supported market.
  assert.deepEqual([...BACHS_USD_PAYMENT_METHOD_TYPES], [
    "USD_CARD", "MOMO_GHS", "MOMO_KES", "MOMO_TZS", "MOMO_UGX",
    "MOMO_XAF", "MOMO_XOF", "MOMO_RWF", "MOMO_MWK", "MOMO_ZMW",
  ]);
  assert.deepEqual(bachsUsdPaymentMethodTypes({}), [...BACHS_USD_PAYMENT_METHOD_TYPES]);
  assert.deepEqual(
    bachsUsdPaymentMethodTypes({ BACHS_PAYMENT_METHOD_TYPES: "usd_card, momo_ghs" }),
    ["USD_CARD", "MOMO_GHS"],
  );
  assert.deepEqual(
    bachsUsdPaymentMethodTypes({ BACHS_PAYMENT_METHOD_TYPES: "!!!" }),
    [...BACHS_USD_PAYMENT_METHOD_TYPES],
  );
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

await test("webhook route: thin wrapper over the certified handler", async () => {
  const route = await read("app/api/webhooks/bachs/route.ts");
  assert.match(route, /handleBachsWebhook\(/);
  assert.match(route, /fulfilBachsExternalEvent/);
  assert.match(route, /registerBachsExpiredCheckout/);
  assert.match(route, /completePaidCheckout/);
  assert.match(route, /trackNativeCoursePurchase/);
  const handler = await read("lib/payments/bachs-webhook-handler.ts");
  const verifyIdx = handler.indexOf("verifyBachsWebhookSignature({");
  const parseIdx = handler.indexOf("parseBachsEvent(params.rawBody)");
  assert.ok(verifyIdx > -1 && parseIdx > verifyIdx, "signature check must precede parsing");
  assert.match(handler, /bachsEventAlreadySeen/);
  assert.match(handler, /status: 401/);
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

await test("bachs client: documented session shape (string amount, corridors)", async () => {
  const client = await read("lib/payments/bachs.ts");
  assert.match(client, /payment_method_types: bachsUsdPaymentMethodTypes\(/);
  assert.match(client, /amount: bachsMinorToAmountString\(params\.amountMinor\)/);
  assert.doesNotMatch(client, /currency_options:/);
  assert.match(client, /currency: "USD";/);
  assert.doesNotMatch(client, /currency: "NGN";/);
  // Merchant absorbs the processing fee (owner decision 2026-12-11):
  // buyer total must equal the exact course price, like payment links.
  assert.match(client, /customer_bears_fee: false,/);
  assert.doesNotMatch(client, /customer_bears_fee: true/);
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


/* ==================================================================== */
/* International payment-link funnel: END-TO-END OFFLINE SIMULATION      */
/*                                                                       */
/* No test payment is possible and no real charge may be made, so this   */
/* drives signed, documented-shape payloads (docs.bachs.io, 2026-12-10)  */
/* through the actual webhook handler + external fulfilment + recovery   */
/* registration with the Bachs API verification layer stubbed to the      */
/* documented session shape. Nothing is sent to Meta/Resend/Bachs.       */
/* ==================================================================== */

const { identifyBachsExternalProduct, BACHS_EXTERNAL_PRODUCTS } = await import(
  join(root, "lib/payments/bachs-external-products.ts")
);
const { fulfilBachsExternalPayment, normalizeBachsSession } = await import(
  join(root, "lib/payments/bachs-external-fulfillment.ts")
);
const { handleBachsWebhook } = await import(join(root, "lib/payments/bachs-webhook-handler.ts"));
const { registerBachsExpiredCheckout } = await import(
  join(root, "lib/payment-recovery/bachs-expired.ts")
);
const recoveryEngine = await import(join(root, "lib/payment-recovery/engine.ts"));
const { readRecoveryConfig } = await import(join(root, "lib/payment-recovery/config.ts"));
const { renderUsdRecoveryEmail, formatUsd } = await import(
  join(root, "lib/payment-recovery/templates-usd.ts")
);
const { buildMetaPurchaseEvent, normalizePhoneDigits } = await import(
  join(root, "lib/purchase-tracking-payload.ts")
);
const { createHash } = await import("node:crypto");

const MASTERCLASS = BACHS_EXTERNAL_PRODUCTS[0];
const BUNDLE = BACHS_EXTERNAL_PRODUCTS[1];
const AGENCY = BACHS_EXTERNAL_PRODUCTS[2];

/* In-memory DB fake (transactions/courses/enrollments/profiles/recovery) */
function simDb() {
  const tables = {};
  let seq = 0;
  const t = (name) => (tables[name] ??= []);
  const UNIQUE = {
    transactions: [(r) => `ref:${r.reference}`],
    payment_recovery_groups: [
      (r) => (r.is_open ? `open:${r.customer_email.toLowerCase()}:${r.product_type}:${r.product_id}` : null),
      (r) => `bank:${r.bank_reference}`,
      (r) => `tok:${r.retry_token}`,
    ],
    payment_recovery_attempts: [(r) => `ref:${r.reference}`],
    payment_recovery_messages: [(r) => `step:${r.group_id}:${r.step}:${r.manual_seq ?? 0}`],
    enrollments: [(r) => `enr:${r.student_id}:${r.course_id}`],
  };
  const DEFAULTS = {
    payment_recovery_groups: { recovery_status: "none", is_open: true, emails_sent: 0, provider: "paystack" },
    payment_recovery_attempts: { verify_count: 0, verify_failures: 0, provider: "paystack" },
  };
  const pick = (row, col) => {
    if (col.includes("->>")) {
      const [c, k] = col.split("->>");
      return row[c]?.[k] ?? null;
    }
    return row[col] ?? null;
  };
  function violates(table, row, ignore) {
    for (const key of UNIQUE[table] ?? []) {
      const k = key(row);
      if (k && t(table).some((r) => r !== ignore && key(r) === k)) return true;
    }
    return false;
  }
  function builder(table) {
    const st = { op: "select", filters: [], payload: null, want: false, order: null, max: null };
    const match = (row) =>
      st.filters.every(({ type, col, val }) => {
        const v = pick(row, col);
        if (type === "eq") return v === val;
        if (type === "is") return v === val;
        if (type === "not_is") return v !== val;
        if (type === "in") return val.includes(v);
        if (type === "lte") return v !== null && String(v) <= String(val);
        if (type === "gte") return v !== null && String(v) >= String(val);
        return true;
      });
    async function exec() {
      await new Promise((r) => setImmediate(r));
      const rows = t(table);
      if (st.op === "insert") {
        const row = { ...(DEFAULTS[table] ?? {}), ...st.payload };
        row.id ??= `${table}_${++seq}`;
        row.created_at ??= new Date().toISOString();
        if (violates(table, row)) return { data: null, error: { code: "23505", message: "duplicate key" } };
        rows.push(row);
        return { data: st.want ? [{ ...row }] : null, error: null };
      }
      if (st.op === "update") {
        const hit = rows.filter(match);
        for (const row of hit) {
          if (violates(table, { ...row, ...st.payload }, row)) {
            return { data: null, error: { code: "23505", message: "duplicate key" } };
          }
          Object.assign(row, st.payload);
        }
        return { data: st.want ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      let hit = rows.filter(match).map((r) => ({ ...r }));
      if (st.order) hit.sort((a, b) => String(a[st.order]).localeCompare(String(b[st.order])));
      if (st.max != null) hit = hit.slice(0, st.max);
      return { data: hit, error: null };
    }
    const api = {
      insert(p) { st.op = "insert"; st.payload = p; return api; },
      update(p) { st.op = "update"; st.payload = p; return api; },
      select() { st.want = true; return api; },
      eq(col, val) { st.filters.push({ type: "eq", col, val }); return api; },
      is(col, val) { st.filters.push({ type: "is", col, val }); return api; },
      not(col, op, val) { st.filters.push({ type: "not_is", col, val }); return api; },
      in(col, val) { st.filters.push({ type: "in", col, val }); return api; },
      lte(col, val) { st.filters.push({ type: "lte", col, val }); return api; },
      gte(col, val) { st.filters.push({ type: "gte", col, val }); return api; },
      order(col) { st.order = col; return api; },
      limit(n) { st.max = n; return api; },
      async maybeSingle() {
        const r = await exec();
        return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error };
      },
      then(res, rej) { return exec().then(res, rej); },
    };
    return api;
  }
  return { from: builder, tables, t };
}

function seedCourses(db) {
  db.t("courses").push(
    { id: MASTERCLASS.courseId, title: "AI Ads Automation Masterclass", visibility: "published" },
    { id: BUNDLE.additionalCourseIds[0], title: "AI Ads Profit Kit", visibility: "draft" },
    { id: AGENCY.courseId, title: "AI Ad Agency Program", visibility: "published" },
  );
}

/** Documented GET /v1/checkout-sessions/{id} shape for a paid link checkout. */
function documentedSession({ checkoutId, product, email, name, phone, billingCurrency = "USD", chargeAmount, chargeCurrency, paymentMethod = "CARD" }) {
  const amount = (product.expectedAmountMinor / 100).toFixed(2);
  return {
    checkout_id: checkoutId,
    status: "completed",
    payment_status: "succeeded",
    source_type: "PAYMENT_LINK",
    amount,
    currency: "USD",
    billing_currency: billingCurrency,
    reference: null,
    payment_method: paymentMethod,
    customer: { id: "cust_1", email, name },
    customer_details: { email, name },
    products: [
      {
        product_id: product.productId,
        product_name: product.title,
        quantity: 1,
        unit_amount: amount,
        currency: "USD",
        price_type: "fixed",
        line_total: amount,
      },
    ],
    charge: {
      payment_id: "pay_1",
      billing_reason: "purchase",
      status: "succeeded",
      amount: chargeAmount ?? amount,
      currency: chargeCurrency ?? "USD",
      fee_usd: "0.38",
    },
    metadata: {},
    success_url: product.successUrl,
    created_at: "2026-12-10T10:00:00.000Z",
    expires_at: "2026-12-10T11:00:00.000Z",
    completed_at: "2026-12-10T10:05:00.000Z",
    ...(phone ? { customer: { id: "cust_1", email, name, phone_number: phone } } : {}),
  };
}

/** Documented collection.succeeded shape (adaptive: payment currency). */
function collectionEvent({ checkoutId, product, email, name, amount, currency, settlementAmount, settlementCurrency }) {
  return {
    id: `evt_${checkoutId}_col`,
    type: "collection.succeeded",
    created_at: "2026-12-10T10:05:01.000Z",
    organization_id: "acct_1",
    data: {
      charge_id: "ch_1a2b3c",
      checkout_id: checkoutId,
      reference: null,
      status: "SUCCEEDED",
      amount,
      currency,
      settlement_amount: settlementAmount,
      settlement_currency: settlementCurrency,
      processing_fee: "0.38",
      processing_fee_currency: "USD",
      fee_bearer: "merchant",
      product_cart: [{ product_id: product.productId, quantity: 1 }],
      customer: { id: "cust_1", email, name },
      payment_method_details: { type: "card", card: { brand: "visa", last4: "4242" } },
      metadata: {},
    },
  };
}

/** Documented checkout.completed shape (no product field). */
function completedEvent({ checkoutId, product, email, name, phone }) {
  const amount = (product.expectedAmountMinor / 100).toFixed(2);
  return {
    id: `evt_${checkoutId}_done`,
    type: "checkout.completed",
    created_at: "2026-12-10T10:05:02.000Z",
    organization_id: "acct_1",
    data: {
      checkout_id: checkoutId,
      status: "completed",
      mode: "payment",
      payment_status: "paid",
      amount,
      subtotal: amount,
      discount: null,
      currency: "USD",
      reference: null,
      customer: { customer_id: "cust_1", email, name, phone_number: phone ?? null, metadata: {} },
      customer_details: { email, name },
      charge: {
        id: "ch_1a2b3c",
        amount,
        currency: "USD",
        settlement_currency: "USD",
        settlement_amount: amount,
        status: "succeeded",
        metadata: {},
      },
      subscription: null,
      success_url: product.successUrl,
      metadata: {},
      completed_at: "2026-12-10T10:05:00.000Z",
      expires_at: "2026-12-10T11:00:00.000Z",
      created_at: "2026-12-10T10:00:00.000Z",
    },
  };
}

function simHarness({ sessions = {} } = {}) {
  const db = simDb();
  seedCourses(db);
  const calls = { enrolled: [], emails: [], capi: [], logs: [], students: [] };
  let studentSeq = 0;
  const deps = {
    db,
    now: () => Date.parse("2026-12-10T10:06:00Z"),
    verifySession: async (checkoutId) => {
      const raw = sessions[checkoutId];
      return raw ? normalizeBachsSession(raw) : null;
    },
    resolveStudent: async ({ email, fullName }) => {
      const existing = db.t("profiles").find((p) => p.email === email);
      if (existing) {
        return { studentId: existing.id, email, fullName: existing.full_name, isNewAccount: false };
      }
      const student = { id: `student_${++studentSeq}`, email, full_name: fullName ?? email };
      db.t("profiles").push(student);
      calls.students.push(student);
      return { studentId: student.id, email, fullName: student.full_name, isNewAccount: true, password: "sim-password" };
    },
    enroll: async (params) => {
      calls.enrolled.push(params);
      // Mirror fulfillPurchase: enrol + claim pending tx to success.
      if (!db.t("enrollments").some((e) => e.student_id === params.studentId && e.course_id === params.courseId)) {
        db.t("enrollments").push({ id: `enr_${calls.enrolled.length}`, student_id: params.studentId, course_id: params.courseId });
      }
      if (!params.skipTransaction) {
        const tx = db.t("transactions").find((r) => r.reference === params.reference && r.status === "pending");
        if (tx) tx.status = "success";
      }
      return { ok: true };
    },
    sendAccessEmail: async (params) => {
      calls.emails.push({ ...params, type: "bachs_course_access", provider: "bachs" });
      return { sent: true };
    },
    trackPurchase: async (ctx) => {
      calls.capi.push(ctx);
      return { meta: "sent" };
    },
    log: (level, event, fields) => calls.logs.push({ level, event, fields }),
  };
  const webhookDeps = {
    db,
    webhookSecret: SECRET,
    nowSeconds: () => NOW,
    completePaidCheckout: async () => ({ ok: true }),
    trackNativePurchase: async () => {},
    fulfilExternal: (params) => fulfilBachsExternalPayment(deps, params),
    registerExpired: async () => ({ ok: true, reason: "not_used_in_this_sim" }),
    log: deps.log,
  };
  const deliver = async (payload) => {
    const rawBody = JSON.stringify(payload);
    return handleBachsWebhook(webhookDeps, {
      rawBody,
      signatureV2Header: signV2(rawBody, NOW),
      legacySignatureHeader: null,
      timestampHeader: String(NOW),
    });
  };
  return { db, calls, deps, webhookDeps, deliver };
}

await test("identification: exact product/link ids only, fail-closed", () => {
  assert.equal(identifyBachsExternalProduct({ productIds: [MASTERCLASS.productId] }).product.key, "ai_ads_masterclass");
  assert.equal(identifyBachsExternalProduct({ paymentLinkId: BUNDLE.paymentLinkId }).product.key, "ai_ads_masterclass_profit_kit");
  assert.equal(identifyBachsExternalProduct({ productIds: ["prod_unknown"] }).reason, "unknown_product");
  assert.equal(identifyBachsExternalProduct({ productIds: [] }).reason, "no_product_identity");
  assert.equal(
    identifyBachsExternalProduct({ productIds: [MASTERCLASS.productId], paymentLinkId: AGENCY.paymentLinkId }).reason,
    "conflicting_product_identity",
  );
  assert.equal(
    identifyBachsExternalProduct({ productIds: [MASTERCLASS.productId, AGENCY.productId] }).reason,
    "conflicting_product_identity",
  );
});

await test("amount guard: unit mismatch and adaptive currency are diagnostic", () => {
  assert.deepEqual(
    classifyBachsExternalAmount({ expectedAmountMinor: 1999, verifiedAmountMinor: 1999, verifiedCurrency: "USD" }),
    { ok: true },
  );
  assert.equal(
    classifyBachsExternalAmount({ expectedAmountMinor: 1999, verifiedAmountMinor: 199900, verifiedCurrency: "USD" }).reason,
    "unit_mismatch_suspected",
  );
  assert.equal(
    classifyBachsExternalAmount({ expectedAmountMinor: 199900, verifiedAmountMinor: 1999, verifiedCurrency: "USD" }).reason,
    "unit_mismatch_suspected",
  );
  assert.equal(
    classifyBachsExternalAmount({ expectedAmountMinor: 1999, verifiedAmountMinor: 24280, verifiedCurrency: "GHS" }).reason,
    "currency_mismatch",
  );
  assert.equal(parseBachsAmountMinor("19.99"), 1999);
  assert.equal(parseBachsAmountMinor("242.80"), 24280);
  assert.equal(parseBachsAmountMinor("garbage"), null);
});

await test("phone: international numbers never force-prefixed with 234", () => {
  assert.equal(normalizePhoneDigits("+233241234567", { assumeNigerian: false }), "233241234567");
  assert.equal(normalizePhoneDigits("+254712345678", { assumeNigerian: false }), "254712345678");
  assert.equal(normalizePhoneDigits("0241234567", { assumeNigerian: false }), undefined);
  assert.equal(normalizePhoneDigits("08031234567", { assumeNigerian: false }), "2348031234567");
  assert.equal(normalizePhoneDigits("08031234567"), "2348031234567");
  assert.equal(normalizePhoneDigits("+2348031234567"), "2348031234567");
});

for (const product of BACHS_EXTERNAL_PRODUCTS) {
  await test(`E2E sim: ${product.key} collection+completed pair enrols once, CAPI once`, async () => {
    const checkoutId = `chk_sim_${product.key}`;
    const email = "ama@example.com";
    const session = documentedSession({ checkoutId, product, email, name: "Ama Serwaa", phone: "+233241234567" });
    const sim = simHarness({ sessions: { [checkoutId]: session } });
    const amount = (product.expectedAmountMinor / 100).toFixed(2);

    const first = await sim.deliver(
      collectionEvent({ checkoutId, product, email, name: "Ama Serwaa", amount, currency: "USD", settlementAmount: amount, settlementCurrency: "USD" }),
    );
    assert.equal(first.status, 200);
    assert.equal(first.body.external, true);

    const tx = sim.db.t("transactions").find((r) => r.reference === checkoutId);
    assert.ok(tx, "transaction row created");
    assert.equal(tx.provider, "bachs");
    assert.equal(tx.currency, "USD");
    assert.equal(tx.amount, product.expectedAmountMinor);
    assert.equal(tx.status, "success");
    assert.equal(tx.course_id, product.courseId);
    assert.equal(tx.provider_data.product_key, product.key);
    assert.equal(tx.provider_data.fulfillment_status, "enrolled");
    assert.ok(tx.provider_data.purchase_tracking_sent_at, "CAPI marker in provider_data");

    const enrolledCourses = sim.db.t("enrollments").map((e) => e.course_id).sort();
    assert.deepEqual(enrolledCourses, [product.courseId, ...product.additionalCourseIds].sort());
    assert.ok(sim.calls.emails.length >= 1);
    assert.equal(sim.calls.emails[0].type, "bachs_course_access");
    assert.equal(sim.calls.emails[0].provider, "bachs");
    assert.equal(sim.calls.emails[0].reference, checkoutId);

    assert.equal(sim.calls.capi.length, 1);
    const capi = sim.calls.capi[0];
    assert.equal(capi.reference, checkoutId);
    assert.equal(capi.product.valueMajor, product.expectedAmountMinor / 100);
    assert.equal(capi.product.currency, "USD");
    assert.equal(capi.product.metaPixelId, "1043090941844015");
    assert.equal(capi.assumeNigerianPhone, false);
    // Payload shape: hashed email, event_id = reference, GH phone intact.
    const payload = buildMetaPurchaseEvent(
      { ...capi, customerPhone: "+233241234567" },
      NOW,
    );
    const event = payload.data[0];
    assert.equal(event.event_id, checkoutId);
    assert.equal(event.custom_data.value, product.expectedAmountMinor / 100);
    assert.equal(event.custom_data.currency, "USD");
    assert.equal(event.user_data.em[0], createHash("sha256").update(email).digest("hex"));
    assert.equal(
      event.user_data.ph[0],
      createHash("sha256").update("233241234567").digest("hex"),
    );

    // Second event of the pair + a duplicate redelivery: no-ops.
    const second = await sim.deliver(completedEvent({ checkoutId, product, email, name: "Ama Serwaa", phone: "+233241234567" }));
    assert.equal(second.status, 200);
    assert.equal(second.body.alreadyFulfilled, true);
    const dupe = await sim.deliver(
      collectionEvent({ checkoutId, product, email, name: "Ama Serwaa", amount, currency: "USD", settlementAmount: amount, settlementCurrency: "USD" }),
    );
    assert.equal(dupe.status, 200);
    assert.equal(sim.db.t("transactions").length, 1);
    assert.equal(sim.calls.capi.length, 1, "CAPI fires once per reference");
    assert.equal(sim.db.t("enrollments").length, 1 + product.additionalCourseIds.length);
  });
}

await test("E2E sim: adaptive-pricing GHS collection still fulfils on USD base", async () => {
  const checkoutId = "chk_sim_adaptive";
  const email = "kwame@example.com";
  const session = documentedSession({
    checkoutId, product: MASTERCLASS, email, name: "Kwame Mensah",
    billingCurrency: "GHS", chargeAmount: "242.80", chargeCurrency: "GHS", paymentMethod: "MOMO_GHS",
  });
  const sim = simHarness({ sessions: { [checkoutId]: session } });
  const res = await sim.deliver(
    collectionEvent({
      checkoutId, product: MASTERCLASS, email, name: "Kwame Mensah",
      amount: "242.80", currency: "GHS", settlementAmount: "19.61", settlementCurrency: "USD",
    }),
  );
  assert.equal(res.status, 200);
  const tx = sim.db.t("transactions")[0];
  assert.equal(tx.status, "success");
  assert.equal(tx.amount, 1999);
  assert.equal(tx.currency, "USD");
  assert.equal(tx.provider_data.charge_currency, "GHS");
  assert.equal(sim.db.t("enrollments").length, 1);
});

await test("E2E sim: unknown product held with full payload, nobody enrolled", async () => {
  const checkoutId = "chk_sim_unknown";
  const session = documentedSession({ checkoutId, product: MASTERCLASS, email: "x@example.com", name: "X" });
  session.products = [{ product_id: "prod_not_in_catalog", quantity: 1, unit_amount: "19.99", currency: "USD" }];
  const sim = simHarness({ sessions: { [checkoutId]: session } });
  const payload = collectionEvent({
    checkoutId, product: { ...MASTERCLASS, productId: "prod_not_in_catalog" },
    email: "x@example.com", name: "X", amount: "19.99", currency: "USD",
    settlementAmount: "19.61", settlementCurrency: "USD",
  });
  const res = await sim.deliver(payload);
  assert.equal(res.status, 200);
  assert.equal(res.body.held, true);
  assert.equal(res.body.reason, "unknown_product");
  const tx = sim.db.t("transactions")[0];
  assert.equal(tx.status, "pending");
  assert.equal(tx.provider_data.fulfillment_status, "attribution_required");
  assert.equal(tx.provider_data.held_reason, "unknown_product");
  assert.deepEqual(tx.provider_data.raw_event, payload);
  assert.ok(tx.provider_data.verification, "verification response recorded");
  assert.equal(sim.db.t("enrollments").length, 0);
  assert.equal(sim.calls.capi.length, 0);
  assert.equal(sim.calls.emails.length, 0);
});

await test("E2E sim: amount mismatch / unit mismatch / local-currency base all held", async () => {
  const cases = [
    { name: "mismatch", mutate: (s) => { s.amount = "9.99"; s.products[0].unit_amount = "9.99"; }, reason: "amount_mismatch" },
    { name: "unit", mutate: (s) => { s.amount = "1999.00"; }, reason: "unit_mismatch_suspected" },
    { name: "localbase", mutate: (s) => { s.amount = "242.80"; s.currency = "GHS"; }, reason: "currency_mismatch" },
  ];
  for (const c of cases) {
    const checkoutId = `chk_sim_${c.name}`;
    const session = documentedSession({ checkoutId, product: MASTERCLASS, email: "y@example.com", name: "Y" });
    c.mutate(session);
    const sim = simHarness({ sessions: { [checkoutId]: session } });
    const res = await sim.deliver(completedEvent({ checkoutId, product: MASTERCLASS, email: "y@example.com", name: "Y" }));
    assert.equal(res.body.held, true, c.name);
    assert.equal(res.body.reason, c.reason, c.name);
    assert.equal(sim.db.t("enrollments").length, 0, c.name);
    assert.equal(sim.calls.capi.length, 0, c.name);
    assert.equal(sim.db.t("transactions")[0].provider_data.held_reason, c.reason, c.name);
  }
});

await test("E2E sim: verification unavailable held + retryable, then fulfils on retry", async () => {
  const checkoutId = "chk_sim_retry";
  const email = "zainab@example.com";
  const sessions = {};
  const sim = simHarness({ sessions });
  const payload = completedEvent({ checkoutId, product: MASTERCLASS, email, name: "Zainab" });
  const first = await sim.deliver(payload);
  assert.equal(first.status, 503);
  assert.equal(first.body.held, true);
  assert.equal(sim.db.t("transactions")[0].provider_data.held_reason, "verification_unavailable");
  sessions[checkoutId] = documentedSession({ checkoutId, product: MASTERCLASS, email, name: "Zainab" });
  const second = await sim.deliver(payload);
  assert.equal(second.status, 200);
  assert.equal(sim.db.t("transactions")[0].status, "success");
  assert.equal(sim.db.t("enrollments").length, 1);
});

await test("E2E sim: missing email held; bad signature rejected; free checkout ignored", async () => {
  const checkoutId = "chk_sim_noemail";
  const session = documentedSession({ checkoutId, product: MASTERCLASS, email: "a@example.com", name: "A" });
  session.customer = null;
  session.customer_details = null;
  const sim = simHarness({ sessions: { [checkoutId]: session } });
  const payload = completedEvent({ checkoutId, product: MASTERCLASS, email: "a@example.com", name: "A" });
  payload.data.customer = null;
  payload.data.customer_details = null;
  const res = await sim.deliver(payload);
  assert.equal(res.body.reason, "missing_email");
  assert.equal(sim.db.t("enrollments").length, 0);

  const rawBody = JSON.stringify(payload);
  const bad = await handleBachsWebhook(sim.webhookDeps, {
    rawBody,
    signatureV2Header: signV2(rawBody, NOW, "whsec_wrong"),
    legacySignatureHeader: null,
  });
  assert.equal(bad.status, 401);

  const free = completedEvent({ checkoutId: "chk_sim_free", product: MASTERCLASS, email: "a@example.com", name: "A" });
  free.data.payment_status = "no_payment_required";
  free.data.amount = "0";
  const freeRes = await sim.deliver(free);
  assert.equal(freeRes.status, 200);
  assert.equal(freeRes.body.ignored, "no_payment_required");
});

/* ---------------- checkout.expired → USD recovery ---------------- */

function recoverySim({ sessions = {}, enrolledEmails = new Set(), sendingEnabled = false, dailyCap, bachsWindow } = {}) {
  const db = simDb();
  seedCourses(db);
  const calls = { emails: [], verifyBachs: [], verifyPaystack: [] };
  let tokenSeq = 0;
  const clock = { now: Date.parse("2026-12-10T12:00:00Z") };
  const deps = {
    now: () => clock.now,
    config: {
      ...readRecoveryConfig({
        PAYMENT_RECOVERY_WINDOW_START_MINUTES: "0",
        PAYMENT_RECOVERY_WINDOW_END_MINUTES: "1440",
        ...(sendingEnabled ? { BACHS_RECOVERY_SENDING_ENABLED: "1" } : {}),
        ...(dailyCap !== undefined ? { BACHS_RECOVERY_DAILY_CAP: String(dailyCap) } : {}),
        ...(bachsWindow ? {
          BACHS_RECOVERY_WINDOW_START_MINUTES: String(bachsWindow[0]),
          BACHS_RECOVERY_WINDOW_END_MINUTES: String(bachsWindow[1]),
        } : {}),
      }),
      enabled: true,
    },
    siteUrl: "https://www.digitalskillx.com",
    randomToken: () => `tok${++tokenSeq}`.padEnd(32, "0"),
    newReference: () => `ref_${++tokenSeq}`,
    verify: async (reference) => {
      calls.verifyPaystack.push(reference);
      return { kind: "error", message: "must_not_be_called_for_bachs" };
    },
    verifyBachs: async (reference) => {
      calls.verifyBachs.push(reference);
      const raw = sessions[reference];
      if (!raw) return { kind: "error", message: "unreachable" };
      const session = normalizeBachsSession(raw);
      if (session.paymentStatus === "succeeded" || session.status === "completed") {
        return { kind: "ok", status: "success", amount: session.baseAmountMinor, currency: session.baseCurrency };
      }
      if (session.status === "expired") return { kind: "ok", status: "abandoned", gatewayResponse: "checkout_expired" };
      return { kind: "ok", status: "pending" };
    },
    completePaidCheckout: async () => ({ ok: false, error: "must_not_be_called_for_bachs" }),
    completeExternalPayment: async () => ({ ok: true }),
    isAlreadyPaid: async (group) =>
      enrolledEmails.has(group.customer_email) ? { matched: "enrollment" } : null,
    sendEmail: async (params) => {
      calls.emails.push(params);
      return { messageId: `msg_${calls.emails.length}` };
    },
    loadProduct: async () => null,
    createPendingTransaction: async () => {},
    initializePaystack: async () => ({ authorizationUrl: "https://paystack.example" }),
    fulfilBankTransfer: async () => ({ ok: true }),
  };
  return { db, deps, calls, clock, sessions };
}

function expiredEvent({ checkoutId, email, name }) {
  return {
    id: `evt_${checkoutId}_exp`,
    type: "checkout.expired",
    created_at: "2026-12-10T11:00:00.000Z",
    organization_id: "acct_1",
    data: {
      checkout_id: checkoutId,
      status: "expired",
      mode: "payment",
      payment_status: null,
      amount: "19.99",
      subtotal: "19.99",
      discount: null,
      currency: "USD",
      reference: null,
      customer: { customer_id: "cust_1", email, name, phone_number: "+233241234567", metadata: {} },
      charge: null,
      subscription: null,
      success_url: MASTERCLASS.successUrl,
      metadata: {},
      completed_at: null,
      expires_at: "2026-12-10T11:00:00.000Z",
      created_at: "2026-12-10T10:00:00.000Z",
    },
  };
}

function expiredSession({ checkoutId, product, email, name }) {
  const session = documentedSession({ checkoutId, product, email, name });
  session.status = "expired";
  session.payment_status = null;
  session.charge = null;
  session.completed_at = null;
  return session;
}

await test("E2E sim: checkout.expired registers USD group; gate OFF sends nothing", async () => {
  const checkoutId = "chk_sim_expired";
  const email = "efua@example.com";
  const sessions = { [checkoutId]: expiredSession({ checkoutId, product: MASTERCLASS, email, name: "Efua" }) };
  const sim = recoverySim({ sessions });
  const result = await registerBachsExpiredCheckout(
    {
      db: sim.db,
      recoveryDeps: sim.deps,
      verifySession: async (id) => (sessions[id] ? normalizeBachsSession(sessions[id]) : null),
      isEnrolled: async () => false,
      isCheckoutPaid: async () => false,
      log: () => {},
    },
    { event: parseBachsEvent(JSON.stringify(expiredEvent({ checkoutId, email, name: "Efua" }))), rawEvent: expiredEvent({ checkoutId, email, name: "Efua" }) },
  );
  assert.equal(result.ok, true);
  assert.equal(result.reason, "registered");
  const group = sim.db.t("payment_recovery_groups")[0];
  assert.equal(group.provider, "bachs");
  assert.equal(group.currency, "USD");
  assert.equal(group.amount_kobo, 1999);
  assert.equal(group.product_id, "bachs:ai_ads_masterclass");
  assert.equal(group.product_context.payment_link_url, MASTERCLASS.paymentLinkUrl);
  const attempt = sim.db.t("payment_recovery_attempts")[0];
  assert.equal(attempt.reference, checkoutId);
  assert.equal(attempt.provider, "bachs");

  // Reconcile: verified via Bachs only, becomes abandoned, scheduled.
  await recoveryEngine.reconcileAttempts(sim.db, sim.deps);
  assert.deepEqual(sim.calls.verifyBachs, [checkoutId]);
  assert.deepEqual(sim.calls.verifyPaystack, []);
  assert.equal(group.payment_status, "abandoned");
  assert.equal(group.recovery_status, "scheduled");

  // Due messages: gate OFF → postponed, zero emails, group stays open.
  group.next_message_at = new Date(sim.clock.now - 1000).toISOString();
  const summary = await recoveryEngine.processDueMessages(sim.db, sim.deps);
  assert.equal(sim.calls.emails.length, 0);
  assert.equal(summary.sent, 0);
  assert.equal(group.is_open, true);
});

await test("E2E sim: already-enrolled buyer suppressed at registration and in scheduler", async () => {
  const checkoutId = "chk_sim_expired_owned";
  const email = "owner@example.com";
  const sessions = { [checkoutId]: expiredSession({ checkoutId, product: MASTERCLASS, email, name: "Owner" }) };
  const sim = recoverySim({ sessions, enrolledEmails: new Set([email]) });
  const result = await registerBachsExpiredCheckout(
    {
      db: sim.db,
      recoveryDeps: sim.deps,
      verifySession: async (id) => normalizeBachsSession(sessions[id]),
      isEnrolled: async () => true,
      isCheckoutPaid: async () => false,
      log: () => {},
    },
    { event: parseBachsEvent(JSON.stringify(expiredEvent({ checkoutId, email, name: "Owner" }))), rawEvent: null },
  );
  assert.equal(result.reason, "already_enrolled");
  assert.equal(sim.db.t("payment_recovery_groups").length, 0);

  // Scheduler suppression: group exists, buyer enrols before Email 1.
  const sim2 = recoverySim({ sessions, sendingEnabled: true });
  await registerBachsExpiredCheckout(
    {
      db: sim2.db,
      recoveryDeps: sim2.deps,
      verifySession: async (id) => normalizeBachsSession(sessions[id]),
      isEnrolled: async () => false,
      isCheckoutPaid: async () => false,
      log: () => {},
    },
    { event: parseBachsEvent(JSON.stringify(expiredEvent({ checkoutId, email, name: "Owner" }))), rawEvent: null },
  );
  await recoveryEngine.reconcileAttempts(sim2.db, sim2.deps);
  const group = sim2.db.t("payment_recovery_groups")[0];
  group.next_message_at = new Date(sim2.clock.now - 1000).toISOString();
  sim2.deps.isAlreadyPaid = async () => ({ matched: "enrollment" });
  await recoveryEngine.processDueMessages(sim2.db, sim2.deps);
  assert.equal(sim2.calls.emails.length, 0);
  assert.equal(group.is_open, false);
  assert.equal(group.recovered_via ?? null, null, "already-owned never counts as recovered");
});

await test("E2E sim: gate ON sends USD letter with Bachs link, no OPay/WP page", async () => {
  const checkoutId = "chk_sim_expired_send";
  const email = "yaw@example.com";
  const sessions = { [checkoutId]: expiredSession({ checkoutId, product: BUNDLE, email, name: "Yaw" }) };
  const sim = recoverySim({ sessions, sendingEnabled: true });
  await registerBachsExpiredCheckout(
    {
      db: sim.db,
      recoveryDeps: sim.deps,
      verifySession: async (id) => normalizeBachsSession(sessions[id]),
      isEnrolled: async () => false,
      isCheckoutPaid: async () => false,
      log: () => {},
    },
    { event: parseBachsEvent(JSON.stringify(expiredEvent({ checkoutId, email, name: "Yaw" }))), rawEvent: null },
  );
  await recoveryEngine.reconcileAttempts(sim.db, sim.deps);
  const group = sim.db.t("payment_recovery_groups")[0];
  assert.equal(group.amount_kobo, 2498);
  group.next_message_at = new Date(sim.clock.now - 1000).toISOString();
  // hasActiveAttempt guard: attempt is terminal (abandoned) already.
  await recoveryEngine.processDueMessages(sim.db, sim.deps);
  assert.equal(sim.calls.emails.length, 1);
  const html = sim.calls.emails[0].html;
  // CTA is the international dollar-only recovery landing page, tagged
  // with the abandoned bundle product and price — never direct Bachs
  // checkout, never the Nigerian recovery page.
  assert.match(
    html,
    /aimoneycode\.com\.ng\/complete-your-payment-global\/\?product=ai_ads_masterclass_profit_kit&amp;price=24\.98|aimoneycode\.com\.ng\/complete-your-payment-global\/\?product=ai_ads_masterclass_profit_kit&price=24\.98/,
  );
  assert.match(html, /\$24\.98/);
  assert.doesNotMatch(html, /OPay|9067285890|checkout\.bachs\.io|complete-your-payment\//);
  assert.equal(formatUsd(1999), "$19.99");
  const draft = renderUsdRecoveryEmail({
    step: "final_288h", firstName: "Yaw", productTitle: BUNDLE.title,
    amountMinor: 2498, paymentUrl: BUNDLE.paymentLinkUrl, optOutUrl: "https://example.com/out",
  });
  assert.match(draft.html, /\$24\.98|checkout\.bachs\.io/);
});

await test("migration 0065: additive provider dimension, recovered_via bachs", async () => {
  const sql = await read("db/migrations/0065_bachs_intl_recovery.sql");
  assert.match(sql, /add column if not exists provider text not null default 'paystack'/);
  assert.match(sql, /recovered_via in \('paystack', 'bank_transfer', 'bachs'\)/);
  assert.doesNotMatch(sql, /drop table|delete from|truncate|update\s+public\.payment_recovery/i);
});

await test("USD recovery copy owner-approved and gate defaults OFF", async () => {
  const tpl = await read("lib/payment-recovery/templates-usd.ts");
  assert.match(tpl, /Owner-approved 2026-12-10/);
  assert.equal(readRecoveryConfig({}).bachsSendingEnabled, false);
  assert.equal(readRecoveryConfig({ BACHS_RECOVERY_SENDING_ENABLED: "1" }).bachsSendingEnabled, true);
  // USD sending hours + daily cap defaults; Nigerian quiet hours are separate.
  const cfg = readRecoveryConfig({});
  assert.deepEqual(cfg.bachsSendWindow, { startMinutes: 510, endMinutes: 1200 });
  assert.deepEqual(cfg.sendWindow, { startMinutes: 420, endMinutes: 1320 });
  assert.equal(cfg.bachsDailyCap, 50);
  assert.equal(readRecoveryConfig({ BACHS_RECOVERY_DAILY_CAP: "5" }).bachsDailyCap, 5);
});

/* -------- Final phase: copy, suppression, unsubscribe, cap, alerts -------- */

const { USD_RECOVERY_SEQUENCE, usdRecoveryPaymentUrl, USD_RECOVERY_PAYMENT_PAGE_URL } = await import(
  join(root, "lib/payment-recovery/config.ts")
);
const { sendBachsAlert, renderBachsAlert, maskEmail, BACHS_ALERT_RECIPIENT } = await import(
  join(root, "lib/payments/bachs-alerts.ts")
);

await test("USD copy and cadence: all 15 letters, all products, zero banned matches", async () => {
  const banned = /₦|\bNGN\b|naira|Paystack|OPay|9067285890|wahala|quick one|—|(^|\s)#\w|founder/i;
  for (const product of BACHS_EXTERNAL_PRODUCTS) {
    for (const { step } of USD_RECOVERY_SEQUENCE) {
      const email = renderUsdRecoveryEmail({
        step, firstName: "Ama", productTitle: product.title,
        amountMinor: product.expectedAmountMinor,
        paymentUrl: usdRecoveryPaymentUrl(product.key, product.expectedAmountMinor),
        optOutUrl: "https://www.digitalskillx.com/api/payment-recovery/opt-out?t=tok1234567890abcdef",
      });
      const all = `${email.subject} ${email.preview} ${email.html.replace(/<[^>]+>/g, " ")}`;
      assert.doesNotMatch(all, banned, `${product.key}/${step} banned copy`);
      assert.doesNotMatch(all, /\btransfer\b/i, `${product.key}/${step} transfer wording`);
      // CTA: international recovery landing page + product/price params.
      const price = (product.expectedAmountMinor / 100).toFixed(2);
      assert.ok(
        email.html.includes(
          `${USD_RECOVERY_PAYMENT_PAGE_URL}?product=${product.key}&amp;price=${price}`,
        ) ||
          email.html.includes(
            `${USD_RECOVERY_PAYMENT_PAGE_URL}?product=${product.key}&price=${price}`,
          ),
        `${product.key}/${step} CTA landing page`,
      );
      assert.doesNotMatch(email.html, /checkout\.bachs\.io|complete-your-payment\//, `${product.key}/${step} no direct checkout/Nigerian page`);
      assert.match(email.html, /opt-out\?t=/, `${product.key}/${step} unsubscribe link`);
    }
  }
  // Correct dollar amounts per product.
  const prices = { ai_ads_masterclass: "$19.99", ai_ads_masterclass_profit_kit: "$24.98", ai_ad_agency_program: "$29.99" };
  for (const product of BACHS_EXTERNAL_PRODUCTS) {
    const email = renderUsdRecoveryEmail({
      step: "initial", firstName: "Ama", productTitle: product.title,
      amountMinor: product.expectedAmountMinor, paymentUrl: product.paymentLinkUrl,
      optOutUrl: "https://example.com/out",
    });
    assert.match(email.html, new RegExp(prices[product.key].replace("$", "\\$")));
    assert.match(email.html, /don't|didn't|you're|it's/i, "contractions present");
  }
  // Source-level zero-match over the final copy file.
  const tpl = await read("lib/payment-recovery/templates-usd.ts");
  assert.doesNotMatch(tpl, /₦|\bNGN\b|naira|Paystack|OPay|9067285890|wahala|—/i);
});

await test("USD recovery retains its full 15-email cadence", async () => {
  const sim = recoverySim({ sendingEnabled: true });
  const group = await registerExpired(sim, {
    checkoutId: "chk_sim_full_usd_sequence",
    product: MASTERCLASS,
    email: "usd.sequence@example.com",
    name: "Udo",
  });
  for (let i = 0; i < USD_RECOVERY_SEQUENCE.length; i++) {
    group.next_message_at = new Date(sim.clock.now - 1000).toISOString();
    await recoveryEngine.processDueMessages(sim.db, sim.deps);
    if (i < USD_RECOVERY_SEQUENCE.length - 1) {
      const currentOffset = USD_RECOVERY_SEQUENCE[i].afterInitialHours;
      const nextOffset = USD_RECOVERY_SEQUENCE[i + 1].afterInitialHours;
      sim.clock.now += (nextOffset - currentOffset) * 60 * 60 * 1000;
    }
  }
  assert.deepEqual(
    sim.calls.emails.map((email) => email.tags.find((tag) => tag.name === "step")?.value),
    USD_RECOVERY_SEQUENCE.map(({ step }) => step),
  );
  assert.equal(group.recovery_status, "completed");
});

async function registerExpired(sim, { checkoutId, product, email, name }) {
  const sessions = { [checkoutId]: expiredSession({ checkoutId, product, email, name }) };
  Object.assign(sim.sessions, sessions);
  const result = await registerBachsExpiredCheckout(
    {
      db: sim.db, recoveryDeps: sim.deps,
      verifySession: async (id) => normalizeBachsSession(sessions[id]),
      isEnrolled: async () => false, isCheckoutPaid: async () => false, log: () => {},
    },
    { event: parseBachsEvent(JSON.stringify(expiredEvent({ checkoutId, email, name }))), rawEvent: null },
  );
  assert.equal(result.reason, "registered");
  await recoveryEngine.reconcileAttempts(sim.db, sim.deps);
  const group = sim.db.t("payment_recovery_groups").find((g) => g.customer_email === email);
  group.next_message_at = new Date(sim.clock.now - 1000).toISOString();
  return group;
}

await test("USD recovery: unsubscribe stops the sequence", async () => {
  const sim = recoverySim({ sendingEnabled: true });
  const group = await registerExpired(sim, { checkoutId: "chk_sim_unsub", product: MASTERCLASS, email: "unsub@example.com", name: "Una" });
  await recoveryEngine.processDueMessages(sim.db, sim.deps);
  assert.equal(sim.calls.emails.length, 1, "Email 1 sent");
  assert.match(sim.calls.emails[0].html, /opt-out\?t=/);
  const out = await recoveryEngine.optOut(sim.db, sim.deps, group.retry_token);
  assert.equal(out.ok, true);
  assert.equal(group.recovery_status, "opted_out");
  assert.equal(group.next_message_at, null);
  assert.ok(sim.db.t("payment_recovery_suppressions").some((r) => r.email === "unsub@example.com" && r.reason === "opt_out"));
  group.next_message_at = new Date(sim.clock.now - 1000).toISOString();
  group.recovery_status = "in_progress";
  await recoveryEngine.processDueMessages(sim.db, sim.deps);
  assert.equal(sim.calls.emails.length, 1, "no further email after unsubscribe");
});

await test("USD recovery: cadence stops the moment someone pays", async () => {
  const sim = recoverySim({ sendingEnabled: true });
  const group = await registerExpired(sim, { checkoutId: "chk_sim_stoponpay", product: BUNDLE, email: "paid@example.com", name: "Paa" });
  await recoveryEngine.processDueMessages(sim.db, sim.deps);
  assert.equal(sim.calls.emails.length, 1, "Email 1 sent before payment");
  // Buyer pays via the Bachs link mid-sequence: successful attempt lands.
  const attempt = sim.db.t("payment_recovery_attempts")[0];
  attempt.status = "successful";
  group.next_message_at = new Date(sim.clock.now - 1000).toISOString();
  const summary = await recoveryEngine.processDueMessages(sim.db, sim.deps);
  assert.equal(sim.calls.emails.length, 1, "no email after payment");
  assert.equal(summary.closedPaid, 1);
  assert.equal(group.is_open, false);
  assert.equal(group.payment_status, "successful");
  assert.equal(group.recovered_via, "bachs");
  assert.equal(group.next_message_at, null);
});

await test("USD recovery: daily cap postpones, Nigerian groups uncapped", async () => {
  const sim = recoverySim({ sendingEnabled: true, dailyCap: 1 });
  const g1 = await registerExpired(sim, { checkoutId: "chk_sim_cap1", product: MASTERCLASS, email: "cap1@example.com", name: "Cap" });
  await recoveryEngine.processDueMessages(sim.db, sim.deps);
  assert.equal(sim.calls.emails.length, 1, "first USD email within cap");
  const g2 = await registerExpired(sim, { checkoutId: "chk_sim_cap2", product: AGENCY, email: "cap2@example.com", name: "Cap" });
  const summary = await recoveryEngine.processDueMessages(sim.db, sim.deps);
  assert.equal(sim.calls.emails.length, 1, "second USD email held by daily cap");
  assert.equal(summary.capped, 1);
  assert.ok(Date.parse(g2.next_message_at) > sim.clock.now, "postponed to next window");
  assert.equal(g2.is_open, true);
  void g1;
});

await test("USD test-send: owner address only, step validated, real link", async () => {
  const sim = recoverySim({});
  const ok = await recoveryEngine.sendUsdRecoveryTestEmail(sim.db, sim.deps, "initial");
  assert.equal(ok.ok, true);
  assert.equal(sim.calls.emails.length, 1);
  assert.equal(sim.calls.emails[0].to, "bamzonline1@gmail.com");
  assert.match(
    sim.calls.emails[0].html,
    /complete-your-payment-global\/\?product=ai_ads_masterclass(&amp;|&)price=19\.99/,
  );
  assert.doesNotMatch(sim.calls.emails[0].html, /checkout\.bachs\.io/);
  assert.match(sim.calls.emails[0].html, /\$19\.99/);
  assert.match(sim.calls.emails[0].html, /opt-out\?t=/);
  const bad = await recoveryEngine.sendUsdRecoveryTestEmail(sim.db, sim.deps, "nope");
  assert.equal(bad.ok, false);
  assert.equal(sim.calls.emails.length, 1, "invalid step sends nothing");
  const third = await recoveryEngine.sendUsdRecoveryTestEmail(sim.db, sim.deps, "help_12h");
  assert.equal(third.ok, true);
  assert.equal(sim.calls.emails[1].to, "bamzonline1@gmail.com");
});

await test("alerts: held, webhook failure, enrolment failure, rate limit, masking", async () => {
  const sent = [];
  let now = Date.parse("2026-12-10T12:00:00Z");
  const deps = {
    now: () => now,
    siteUrl: "https://www.digitalskillx.com",
    lastSentAt: new Map(),
    sendEmail: async (p) => { sent.push(p); return { messageId: `a_${sent.length}` }; },
  };
  assert.equal(BACHS_ALERT_RECIPIENT, "bamzonline1@gmail.com");
  assert.equal(maskEmail("ama.serwaa@example.com"), "am********@example.com");
  const held = await sendBachsAlert(deps, { kind: "held", reason: "amount_mismatch", reference: "chk_1", customerEmail: "ama.serwaa@example.com" });
  assert.equal(held.sent, true);
  assert.equal(sent[0].to, "bamzonline1@gmail.com");
  assert.doesNotMatch(sent[0].subject, /ama\.serwaa/, "no customer email in subject");
  assert.match(sent[0].html, /am\*\*\*\*\*\*\*\*@example\.com/);
  assert.match(sent[0].html, /chk_1/);
  assert.match(sent[0].html, /admin\/purchase-emails/);
  const dup = await sendBachsAlert(deps, { kind: "held", reason: "amount_mismatch", reference: "chk_1" });
  assert.equal(dup.suppressed, true, "same held reference deduped within the hour");
  const other = await sendBachsAlert(deps, { kind: "held", reason: "amount_mismatch", reference: "chk_2" });
  assert.equal(other.sent, true, "distinct held buyer still alerts");
  const wh1 = await sendBachsAlert(deps, { kind: "webhook_failure", reason: "invalid_signature" });
  const wh2 = await sendBachsAlert(deps, { kind: "webhook_failure", reason: "invalid_signature" });
  assert.equal(wh1.sent, true);
  assert.equal(wh2.suppressed, true, "webhook failure capped at 1 per type per hour");
  const enr = await sendBachsAlert(deps, { kind: "enrolment_failure", reason: "fulfilment_error", reference: "chk_3" });
  assert.equal(enr.sent, true);
  now += 61 * 60_000;
  const wh3 = await sendBachsAlert(deps, { kind: "webhook_failure", reason: "invalid_signature" });
  assert.equal(wh3.sent, true, "alert allowed again after the hour");
  const rendered = renderBachsAlert({ kind: "held", reason: "missing_email", reference: "chk_9" }, "https://www.digitalskillx.com");
  assert.doesNotMatch(rendered.html, /₦|Paystack|OPay|9067285890/);
});

await test("webhook handler alerts on bad signature and held payment", async () => {
  const alerts = [];
  const payload = completedEvent({ checkoutId: "chk_sim_alert_held", product: MASTERCLASS, email: "held@example.com", name: "Held" });
  const sim = simHarness({ sessions: {} });
  sim.webhookDeps.alert = async (input) => { alerts.push(input); };
  const rawBody = JSON.stringify(payload);
  const bad = await handleBachsWebhook(sim.webhookDeps, {
    rawBody, signatureV2Header: signV2(rawBody, NOW, "whsec_wrong"), legacySignatureHeader: null,
  });
  assert.equal(bad.status, 401);
  assert.deepEqual(alerts.map((a) => [a.kind, a.reason]), [["webhook_failure", "invalid_signature"]]);
  const held = await sim.deliver(payload);
  assert.equal(held.body.held, true);
  assert.equal(alerts.length, 2);
  assert.equal(alerts[1].kind, "held");
  assert.equal(alerts[1].reference, "chk_sim_alert_held");
});

/* ---- checkout.expired REAL payload shape (sandbox capture 2026-12-10) ----
 * Event evt_6b83562dbbf0f83dddd10c8c74b54cbd. Unlike the docs shape used
 * above, the real event carries customer_details{email,name} AND
 * metadata{payment_link_id, from_payment_link:true}, charge null,
 * payment_status null, amount "19.99" USD. Regression cases (a)/(b)/(c)
 * mirror the offline simulation recorded in
 * BACHS-SANDBOX-PROOF-2026-12-10.md. */
function realExpiredEvent({ paymentLinkId }) {
  return {
    id: "evt_6b83562dbbf0f83dddd10c8c74b54cbd",
    type: "checkout.expired",
    created_at: "2026-12-10T12:25:38.067015+00:00",
    organization_id: "acct_sandbox",
    data: {
      checkout_id: "chk_gDUgAQp7ozs4S4kw",
      status: "expired",
      mode: "payment",
      payment_status: null,
      amount: "19.99",
      subtotal: "19.99",
      currency: "USD",
      reference: null,
      customer: {
        customer_id: "cust_sandbox",
        email: "bachs-sandbox-test@example.com",
        name: "Sandbox Test",
        phone_number: null,
      },
      customer_details: { email: "bachs-sandbox-test@example.com", name: "Sandbox Test" },
      charge: null,
      success_url: "https://aimoneycode.com.ng/ai-ad-agency-intl/",
      metadata: { payment_link_id: paymentLinkId, from_payment_link: true },
      expires_at: "2026-12-10T12:25:38.067015+00:00",
      created_at: "2026-12-10T11:25:38.067015+00:00",
    },
  };
}

await test("real expired shape: parser extracts link id, customer_details, amount", () => {
  const ev = parseBachsEvent(JSON.stringify(realExpiredEvent({ paymentLinkId: "pl_caff5202e7bd" })));
  assert.equal(ev.kind, "expired");
  assert.equal(ev.checkoutId, "chk_gDUgAQp7ozs4S4kw");
  assert.equal(ev.paymentLinkId, "pl_caff5202e7bd");
  assert.equal(ev.customerEmail, "bachs-sandbox-test@example.com");
  assert.equal(ev.customerName, "Sandbox Test");
  assert.equal(ev.amountMinor, 1999);
  assert.equal(ev.currency, "USD");
  assert.equal(ev.status, "expired");
  assert.equal(ev.paymentStatus, null);
});

await test("real expired shape (a): sandbox link is unknown_product, no group, no email", async () => {
  const raw = realExpiredEvent({ paymentLinkId: "pl_caff5202e7bd" });
  const checkoutId = raw.data.checkout_id;
  // Verified session carries the SANDBOX product/link ids, as in the
  // capture: identification must fail closed, not guess.
  const sandboxSession = expiredSession({
    checkoutId,
    product: MASTERCLASS,
    email: "bachs-sandbox-test@example.com",
    name: "Sandbox Test",
  });
  sandboxSession.products = [
    { ...sandboxSession.products[0], product_id: "prod_0679acc9055a497b8d1e" },
  ];
  sandboxSession.metadata = { payment_link_id: "pl_caff5202e7bd", from_payment_link: true };
  const sessions = { [checkoutId]: sandboxSession };
  const sim = recoverySim({ sessions });
  const result = await registerBachsExpiredCheckout(
    {
      db: sim.db,
      recoveryDeps: sim.deps,
      verifySession: async (id) => (sessions[id] ? normalizeBachsSession(sessions[id]) : null),
      isEnrolled: async () => false,
      isCheckoutPaid: async () => false,
      log: () => {},
    },
    { event: parseBachsEvent(JSON.stringify(raw)), rawEvent: raw },
  );
  assert.equal(result.ok, true);
  assert.equal(result.reason, "unknown_product");
  assert.equal(sim.db.t("payment_recovery_groups").length, 0);
  assert.equal(sim.calls.emails.length, 0);
});

await test("real expired shape (b): live Masterclass link registers USD group, Bachs-only verify", async () => {
  const raw = realExpiredEvent({ paymentLinkId: MASTERCLASS.paymentLinkId });
  const checkoutId = raw.data.checkout_id;
  const sessions = {
    [checkoutId]: expiredSession({
      checkoutId,
      product: MASTERCLASS,
      email: "bachs-sandbox-test@example.com",
      name: "Sandbox Test",
    }),
  };
  const sim = recoverySim({ sessions });
  const result = await registerBachsExpiredCheckout(
    {
      db: sim.db,
      recoveryDeps: sim.deps,
      verifySession: async (id) => (sessions[id] ? normalizeBachsSession(sessions[id]) : null),
      isEnrolled: async () => false,
      isCheckoutPaid: async () => false,
      log: () => {},
    },
    { event: parseBachsEvent(JSON.stringify(raw)), rawEvent: raw },
  );
  assert.equal(result.ok, true);
  assert.equal(result.reason, "registered");
  const group = sim.db.t("payment_recovery_groups")[0];
  assert.equal(group.provider, "bachs");
  assert.equal(group.currency, "USD");
  assert.equal(group.amount_kobo, 1999);
  assert.equal(group.product_id, "bachs:ai_ads_masterclass");
  assert.equal(group.product_context.payment_link_url, "https://checkout.bachs.io/pay/pl_bf594131feb6");
  await recoveryEngine.reconcileAttempts(sim.db, sim.deps);
  assert.deepEqual(sim.calls.verifyBachs, [checkoutId]);
  assert.deepEqual(sim.calls.verifyPaystack, [], "Paystack verify never called for Bachs group");
  assert.equal(group.payment_status, "abandoned");
  assert.equal(group.recovery_status, "scheduled");
});

await test("real expired shape (c): already-enrolled buyer suppressed, no group, no email", async () => {
  const raw = realExpiredEvent({ paymentLinkId: MASTERCLASS.paymentLinkId });
  const checkoutId = raw.data.checkout_id;
  const sessions = {
    [checkoutId]: expiredSession({
      checkoutId,
      product: MASTERCLASS,
      email: "bachs-sandbox-test@example.com",
      name: "Sandbox Test",
    }),
  };
  const sim = recoverySim({ sessions, sendingEnabled: true });
  const result = await registerBachsExpiredCheckout(
    {
      db: sim.db,
      recoveryDeps: sim.deps,
      verifySession: async (id) => normalizeBachsSession(sessions[id]),
      isEnrolled: async () => true,
      isCheckoutPaid: async () => false,
      log: () => {},
    },
    { event: parseBachsEvent(JSON.stringify(raw)), rawEvent: raw },
  );
  assert.equal(result.reason, "already_enrolled");
  assert.equal(sim.db.t("payment_recovery_groups").length, 0);
  assert.equal(sim.calls.emails.length, 0);
});

await test("native checkout create response: documented checkout_url parsed (live bug 2026-12-10)", () => {
  const parsed = parseBachsCheckoutCreateResponse({
    checkout_id: "chk_1M2N3o4P5q6R7s8T",
    checkout_url: "https://checkout.bachs.io/c/Tb5rHn8YkQ2vXpL",
    status: "open",
    reference: "bachs_deadbeef",
  });
  assert.deepEqual(parsed, {
    id: "chk_1M2N3o4P5q6R7s8T",
    url: "https://checkout.bachs.io/c/Tb5rHn8YkQ2vXpL",
  });
});

await test("native checkout create response: legacy url/id accepted, checkout_url wins", () => {
  assert.deepEqual(
    parseBachsCheckoutCreateResponse({ id: "chk_a", url: "https://checkout.bachs.io/c/a" }),
    { id: "chk_a", url: "https://checkout.bachs.io/c/a" },
  );
  assert.equal(
    parseBachsCheckoutCreateResponse({
      checkout_id: "chk_b",
      checkout_url: "https://checkout.bachs.io/c/b",
      url: "https://example.com/wrong",
    }).url,
    "https://checkout.bachs.io/c/b",
  );
});

await test("native checkout create response: missing/invalid halves rejected", () => {
  assert.equal(parseBachsCheckoutCreateResponse(null), null);
  assert.equal(parseBachsCheckoutCreateResponse({ checkout_id: "chk_x" }), null);
  assert.equal(
    parseBachsCheckoutCreateResponse({ checkout_url: "https://checkout.bachs.io/c/x" }),
    null,
  );
  assert.equal(
    parseBachsCheckoutCreateResponse({ checkout_id: "chk_x", checkout_url: "not-a-url" }),
    null,
  );
  assert.equal(
    parseBachsCheckoutCreateResponse({ checkout_id: "  ", checkout_url: "https://x.co" }),
    null,
  );
});

await test("checkout_failure alert: renders, masks email, rate-limits per reason", async () => {
  const sent = [];
  const deps = {
    now: () => 1_767_000_000_000,
    siteUrl: "https://www.digitalskillx.com",
    lastSentAt: new Map(),
    sendEmail: async (p) => {
      sent.push(p);
      return { messageId: "msg_1" };
    },
  };
  const input = {
    kind: "checkout_failure",
    reason: "checkout_create_failed",
    reference: "bachs_deadbeef",
    customerEmail: "buyer@example.com",
    detail: "Bachs did not return a checkout URL.",
  };
  const { subject, html } = renderBachsAlert(input, deps.siteUrl);
  assert.match(subject, /Bachs checkout could not start/);
  assert.ok(!subject.includes("buyer@example.com"));
  assert.ok(html.includes("bu***@example.com"));
  assert.equal((await sendBachsAlert(deps, input)).sent, true);
  const second = await sendBachsAlert(deps, { ...input, reference: "bachs_other" });
  assert.equal(second.suppressed, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "bamzonline1@gmail.com");
});

console.log(`\n${passed} Bachs certification checks passed`);
