#!/usr/bin/env node
/**
 * Payment integrity regressions for external Paystack products.
 * Covers: atomic idempotency under concurrent delivery, product evidence, price checks,
 * non-success states, Draft-course holding and reconcile, operator attribution.
 * Run: npm run test:payment-integrity
 */
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ts = (rel) => pathToFileURL(join(root, rel)).href;

const products = await import(ts("lib/paystack-external-products.ts"));
const { fulfillPaystackExternalCharge } = await import(ts("lib/paystack-external-fulfillment.ts"));
const { reconcileHeldExternalPayments, selectBackfillCandidates } = await import(
  ts("lib/paystack-external-refulfill.ts")
);

const MASTER = products.AI_ADS_AUTOMATION_MASTERCLASS_PRODUCT;
const SOFTWARE = products.BUILD_SOFTWARE_WITH_AI_PRODUCT;
const BUNDLE = products.AI_ADS_MASTERCLASS_PROFIT_KIT_BUNDLE_PRODUCT;
const KIT = products.AI_ADS_PROFIT_KIT_PRODUCT;
const KIT_COURSE_ID = BUNDLE.additionalCourseIds[0];
const AGENCY = products.AI_AD_AGENCY_PROGRAM_PRODUCT;
const AGENCY_39999 = products.AI_AD_AGENCY_PROGRAM_39999_PRODUCT;
const AGENCY_17999 = products.AI_AD_AGENCY_PROGRAM_17999_PRODUCT;
const VAULT = products.DONE_FOR_YOU_VAULT_PRODUCT;
const DFY = products.DONE_FOR_YOU_BUSINESS_PRODUCT;

// ---------------------------------------------------------------------------
// In-memory Supabase fake. Each operation yields first so concurrent callers interleave.
// transactions.reference is UNIQUE. Updates support eq / is / json-path filters and return rows.
// ---------------------------------------------------------------------------
function createFakeAdmin(seed) {
  const tables = {
    transactions: [],
    courses: [...(seed.courses ?? [])],
    enrollments: [],
    profiles: [],
    unmatched_paystack_payments: [],
  };
  let idCounter = 0;
  const stats = { insertConflicts: 0 };
  // Per-table fault injection: when set, every query on that table returns this error.
  const faults = {};

  const pick = (row, column) => {
    if (column.includes("->>")) {
      const [col, key] = column.split("->>");
      const value = row[col]?.[key];
      return value === undefined ? null : value;
    }
    return row[column];
  };

  function builder(table) {
    const state = { op: "select", filters: [], payload: null, wantRows: false, order: null, max: null };
    const matches = (row) =>
      state.filters.every((f) => {
        const v = pick(row, f.column);
        if (f.type === "eq") return v === f.value;
        if (f.type === "is") return v === f.value || (f.value === null && v === undefined);
        if (f.type === "in") return f.value.includes(v);
        if (f.type === "ilike") return String(v ?? "").toLowerCase() === String(f.value).toLowerCase();
        if (f.type === "not_is") return !(v === f.value || (f.value === null && v === undefined));
        if (f.type === "gte") return String(v ?? "") >= String(f.value);
        return true;
      });

    async function exec() {
      await new Promise((r) => setImmediate(r));
      if (faults[table]) return { data: null, error: faults[table] };
      const rows = tables[table];
      if (state.op === "insert") {
        const incoming = { ...state.payload };
        if (table === "transactions") {
          if (rows.some((r) => r.reference === incoming.reference)) {
            stats.insertConflicts += 1;
            return {
              data: null,
              error: { message: 'duplicate key value violates unique constraint "transactions_reference_key"', code: "23505" },
            };
          }
          incoming.id = `tx_${++idCounter}`;
          incoming.created_at = new Date().toISOString();
          incoming.updated_at = `2026-11-15T00:00:00.${String(++idCounter).padStart(6, "0")}+00:00`;
        }
        if (table === "enrollments") {
          if (rows.some((r) => r.student_id === incoming.student_id && r.course_id === incoming.course_id)) {
            return { data: null, error: { message: "duplicate key value", code: "23505" } };
          }
          incoming.id = `en_${++idCounter}`;
        }
        if (table === "unmatched_paystack_payments") {
          if (rows.some((r) => r.reference === incoming.reference)) {
            return { data: null, error: { message: "duplicate key value", code: "23505" } };
          }
          incoming.id = `um_${++idCounter}`;
          incoming.created_at = new Date().toISOString();
          incoming.retry_count = incoming.retry_count ?? 0;
          incoming.alert_count = incoming.alert_count ?? 0;
          incoming.owner_alerted_at = incoming.owner_alerted_at ?? null;
        }
        rows.push(incoming);
        return { data: state.wantRows ? [incoming] : null, error: null };
      }
      if (state.op === "update") {
        const hit = rows.filter(matches);
        for (const row of hit) {
          Object.assign(row, state.payload);
          if (table === "transactions" && !("updated_at" in state.payload)) {
            row.updated_at = `2026-11-15T00:00:00.${String(++idCounter).padStart(6, "0")}+00:00`;
          }
        }
        return { data: state.wantRows ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      let hit = rows.filter(matches).map((r) => ({ ...r }));
      if (state.order) hit.sort((a, b) => String(a[state.order]).localeCompare(String(b[state.order])));
      if (state.max != null) hit = hit.slice(0, state.max);
      return { data: hit, error: null };
    }

    const api = {
      insert(payload) { state.op = "insert"; state.payload = payload; return api; },
      update(payload) { state.op = "update"; state.payload = payload; return api; },
      select() { state.wantRows = true; return api; },
      eq(column, value) { state.filters.push({ type: "eq", column, value }); return api; },
      is(column, value) { state.filters.push({ type: "is", column, value }); return api; },
      in(column, value) { state.filters.push({ type: "in", column, value }); return api; },
      ilike(column, value) { state.filters.push({ type: "ilike", column, value }); return api; },
      not(column, op, value) { if (op === "is") state.filters.push({ type: "not_is", column, value }); return api; },
      gte(column, value) { state.filters.push({ type: "gte", column, value }); return api; },
      order(column) { state.order = column; return api; },
      limit(n) { state.max = n; return api; },
      async maybeSingle() {
        const result = await exec();
        const data = Array.isArray(result.data) ? (result.data[0] ?? null) : result.data;
        return { data, error: result.error };
      },
      then(resolve, reject) { return exec().then(resolve, reject); },
    };
    return api;
  }

  return {
    from: (table) => builder(table),
    auth: { admin: { updateUserById: async () => ({ error: null }) } },
    tables,
    stats,
    faults,
  };
}

// ---------------------------------------------------------------------------
function harness({ masterVisibility = "published", softwareVisibility = "published", failEnrollOnce = false, emailFails = false } = {}) {
  const admin = createFakeAdmin({
    courses: [
      { id: MASTER.defaultCourseId, title: MASTER.title, visibility: masterVisibility },
      { id: SOFTWARE.defaultCourseId, title: SOFTWARE.title, visibility: softwareVisibility },
      // The Profit Kit course is Draft + coming-soon in production by design; bundle
      // enrolment must still grant it (the course gates its own content).
      { id: KIT_COURSE_ID, title: "AI Ads Profit Kit", visibility: "draft" },
      // The AI Ad Agency Program course is Published in production.
      { id: AGENCY.defaultCourseId, title: AGENCY.title, visibility: "published" },
      { id: VAULT.defaultCourseId, title: VAULT.title, visibility: "published" },
    ],
  });
  const calls = { enroll: 0, email: 0, track: 0, createStudent: 0, verify: 0, enrollCourses: [], emailCourses: [], alerts: [] };
  let enrollFailures = failEnrollOnce ? 1 : 0;
  let emailBroken = emailFails;
  const studentsByEmail = new Map();

  const deps = {
    verifyTransaction: async () => { calls.verify += 1; return null; },
    resolveStudent: async (_admin, { email }) => {
      await new Promise((r) => setTimeout(r, 5));
      calls.createStudent += 1;
      if (studentsByEmail.has(email)) {
        return { studentId: studentsByEmail.get(email), isNewAccount: false };
      }
      const id = `student_${studentsByEmail.size + 1}`;
      studentsByEmail.set(email, id);
      return { studentId: id, isNewAccount: true, password: "generated-for-test" };
    },
    enroll: async ({ studentId, courseId, reference, skipTransaction }) => {
      calls.enroll += 1;
      calls.enrollCourses.push(courseId);
      if (enrollFailures > 0) { enrollFailures -= 1; throw new Error("enroll_boom"); }
      await admin.from("enrollments").insert({ student_id: studentId, course_id: courseId });
      // Mirrors fulfillPurchase: skipTransaction leaves the transaction row alone
      // (bundle add-on enrolments must not re-point it away from the primary course).
      if (!skipTransaction) {
        await admin.from("transactions").update({ status: "success", student_id: studentId, course_id: courseId }).eq("reference", reference);
      }
    },
    sendAccessEmail: async ({ courseId }) => {
      calls.email += 1;
      calls.emailCourses.push(courseId);
      await new Promise((r) => setTimeout(r, 5));
      return emailBroken ? { sent: false, error: "smtp_down" } : { sent: true };
    },
    trackPurchase: async () => { calls.track += 1; return { stape: "skipped", meta: "sent", errors: [] }; },
    audit: async () => undefined,
    alertOwner: async (input) => { calls.alerts.push(input); return true; },
  };
  return { admin, deps, calls, fixEmail() { emailBroken = false; } };
}

const verifiedFor = (reference, overrides = {}) => ({
  status: "success",
  reference,
  amount: MASTER.expectedAmountKobo,
  currency: "NGN",
  metadata: { referrer: "https://paystack.shop/pay/ai-ads-masterclass" },
  customer: { email: "buyer@example.com", first_name: "Ada", last_name: "Obi" },
  page: null,
  plan: null,
  ...overrides,
});

const charge = (h, reference, overrides = {}) =>
  fulfillPaystackExternalCharge({
    reference,
    webhookEvent: "charge.success",
    verifiedOverride: verifiedFor(reference, overrides),
    admin: h.admin,
    deps: h.deps,
  });

const handoffCharge = (h, reference, overrides = {}) =>
  fulfillPaystackExternalCharge({
    reference,
    admin: h.admin,
    deps: h.deps,
    handoffPayment: {
      productKey: MASTER.key,
      amount: MASTER.expectedAmountKobo,
      currency: "NGN",
      status: "success",
      customerEmail: "buyer@example.com",
      ...overrides,
    },
  });

const bundleVerifiedFor = (reference, overrides = {}) => ({
  status: "success",
  reference,
  amount: BUNDLE.expectedAmountKobo,
  currency: "NGN",
  metadata: { referrer: "https://paystack.shop/pay/ai-ads-masterclass-profit-kit" },
  customer: { email: "buyer@example.com", first_name: "Ada", last_name: "Obi" },
  page: null,
  plan: null,
  ...overrides,
});

const bundleCharge = (h, reference, overrides = {}) =>
  fulfillPaystackExternalCharge({
    reference,
    webhookEvent: "charge.success",
    verifiedOverride: bundleVerifiedFor(reference, overrides),
    admin: h.admin,
    deps: h.deps,
  });

const agencyVerifiedFor = (reference, overrides = {}) => ({
  status: "success",
  reference,
  amount: AGENCY.expectedAmountKobo,
  currency: "NGN",
  metadata: { referrer: "https://paystack.shop/pay/ai-ad-agency-program" },
  customer: { email: "buyer@example.com", first_name: "Ada", last_name: "Obi" },
  page: null,
  plan: null,
  ...overrides,
});

const agencyCharge = (h, reference, overrides = {}) =>
  fulfillPaystackExternalCharge({
    reference,
    webhookEvent: "charge.success",
    verifiedOverride: agencyVerifiedFor(reference, overrides),
    admin: h.admin,
    deps: h.deps,
  });

const noSideEffects = (h) => {
  assert.equal(h.calls.enroll, 0, "no enrolment");
  assert.equal(h.calls.email, 0, "no access email");
  assert.equal(h.calls.track, 0, "no Purchase event");
  assert.equal(h.admin.tables.enrollments.length, 0, "no enrollment rows");
};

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

// ---------------------------------------------------------------------------
await test("concurrent webhook deliveries create one enrolment, one email and one Purchase", async () => {
  const h = harness();
  const results = await Promise.all(Array.from({ length: 12 }, () => charge(h, "ref_concurrent_1")));
  assert.equal(h.calls.enroll, 1);
  assert.equal(h.calls.email, 1);
  assert.equal(h.calls.track, 1);
  assert.equal(h.admin.tables.enrollments.length, 1);
  assert.equal(h.admin.tables.transactions.length, 1);
  assert.equal(h.calls.createStudent, 1, "only the claim holder resolves the student");
  const winners = results.filter((r) => r.ok && !r.alreadyFulfilled);
  assert.equal(winners.length, 1, "exactly one delivery fulfils");
  for (const r of results.filter((r) => !r.ok)) {
    assert.equal(r.permanent, false, "losers are retryable, not permanent");
    assert.equal(r.status, 503);
  }
  const tx = h.admin.tables.transactions[0];
  assert.equal(tx.status, "success");
  assert.equal(tx.paystack_data.fulfillment_claim_id, null, "claim released");
  // Redelivery after completion does nothing.
  const again = await charge(h, "ref_concurrent_1");
  assert.equal(again.ok, true);
  assert.equal(again.alreadyFulfilled, true);
  assert.equal(h.calls.enroll, 1);
  assert.equal(h.calls.email, 1);
  assert.equal(h.calls.track, 1);
});

await test("concurrent signed handoff deliveries create one enrolment, one email and one Purchase", async () => {
  const h = harness();
  const results = await Promise.all(Array.from({ length: 8 }, () => handoffCharge(h, "ref_handoff_1")));
  assert.equal(h.calls.enroll, 1);
  assert.equal(h.calls.email, 1);
  assert.equal(h.calls.track, 1);
  assert.equal(h.admin.tables.enrollments.length, 1);
  assert.equal(results.filter((r) => r.ok && !r.alreadyFulfilled).length, 1);
});

await test("webhook delivery racing a reconcile run still fulfils once", async () => {
  const h = harness();
  const [a, b, c] = await Promise.all([
    charge(h, "ref_race_mix"),
    handoffCharge(h, "ref_race_mix"),
    fulfillPaystackExternalCharge({
      reference: "ref_race_mix",
      verifiedOverride: verifiedFor("ref_race_mix"),
      attributedProductKey: MASTER.key,
      skipPurchaseTracking: true,
      admin: h.admin,
      deps: h.deps,
    }),
  ]);
  assert.equal(h.calls.enroll, 1);
  assert.equal(h.calls.email, 1);
  assert.ok([a, b, c].filter((r) => r.ok && !r.alreadyFulfilled).length <= 1);
});

await test("distinct references do not block each other", async () => {
  const h = harness();
  const refs = ["ref_a", "ref_b", "ref_c"];
  const results = await Promise.all(
    refs.map((ref, i) => charge(h, ref, { customer: { email: `buyer${i}@example.com` } })),
  );
  assert.ok(results.every((r) => r.ok));
  assert.equal(h.calls.enroll, 3);
  assert.equal(h.calls.email, 3);
});

await test("a live claim blocks other deliveries without side effects", async () => {
  const h = harness();
  await h.admin.from("transactions").insert({
    student_id: null,
    course_id: MASTER.defaultCourseId,
    amount: MASTER.expectedAmountKobo,
    currency: "NGN",
    provider: "paystack",
    reference: "ref_live_claim",
    status: "pending",
    paystack_data: {
      source: "paystack_payment_page",
      product_key: MASTER.key,
      fulfillment_status: "payment_verified",
      fulfillment_claim_id: "someone-else",
      fulfillment_claim_expires_at: new Date(Date.now() + 60_000).toISOString(),
    },
  });
  const result = await charge(h, "ref_live_claim");
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.equal(result.permanent, false);
  noSideEffects(h);
});

await test("an expired claim is taken over by exactly one of many concurrent callers", async () => {
  const h = harness();
  await h.admin.from("transactions").insert({
    student_id: null,
    course_id: MASTER.defaultCourseId,
    amount: MASTER.expectedAmountKobo,
    currency: "NGN",
    provider: "paystack",
    reference: "ref_expired_claim",
    status: "pending",
    paystack_data: {
      source: "paystack_payment_page",
      product_key: MASTER.key,
      fulfillment_status: "payment_verified",
      fulfillment_claim_id: "crashed-worker",
      fulfillment_claim_expires_at: new Date(Date.now() - 1_000).toISOString(),
    },
  });
  const results = await Promise.all(Array.from({ length: 10 }, () => charge(h, "ref_expired_claim")));
  assert.equal(h.calls.enroll, 1);
  assert.equal(h.calls.email, 1);
  assert.equal(h.calls.track, 1);
  assert.equal(results.filter((r) => r.ok && !r.alreadyFulfilled).length, 1);
});

await test("a failed enrolment releases the claim and a retry completes without duplicates", async () => {
  const h = harness({ failEnrollOnce: true });
  const first = await charge(h, "ref_retry");
  assert.equal(first.ok, false);
  assert.equal(first.permanent, false);
  assert.equal(h.calls.email, 0);
  assert.equal(h.calls.track, 0);
  assert.equal(h.admin.tables.transactions[0].paystack_data.fulfillment_claim_id, null);
  const second = await charge(h, "ref_retry");
  assert.equal(second.ok, true);
  assert.equal(h.admin.tables.enrollments.length, 1);
  assert.equal(h.calls.email, 1);
  assert.equal(h.calls.track, 1);
});

await test("a failed access email retries the email only; the verified payment's Purchase fires once and is never repeated", async () => {
  const h = harness({ emailFails: true });
  const first = await charge(h, "ref_email_retry");
  assert.equal(first.ok, false);
  assert.equal(h.calls.track, 1, "Purchase fires for the verified payment even when the access email fails");
  h.fixEmail();
  const second = await charge(h, "ref_email_retry");
  assert.equal(second.ok, true);
  assert.equal(h.admin.tables.enrollments.length, 1);
  assert.equal(h.calls.email, 2);
  assert.equal(h.calls.track, 1, "the retry sends no second Purchase");
  const third = await charge(h, "ref_email_retry");
  assert.equal(third.alreadyFulfilled, true);
  assert.equal(h.calls.email, 2);
  assert.equal(h.calls.track, 1);
});

// ---------------------------------------------------------------------------
await test("failed, pending, abandoned and reversed charges never fulfil", async () => {
  for (const status of ["failed", "pending", "abandoned", "reversed", "ongoing", "queued"]) {
    const h = harness();
    const result = await charge(h, `ref_status_${status}`, { status });
    assert.equal(result.handled, true);
    assert.equal(result.ok, false, status);
    noSideEffects(h);
    assert.equal(h.admin.tables.transactions.length, 0, `${status} leaves no row`);
  }
});

await test("signed handoff with a non-success status never fulfils", async () => {
  for (const status of ["failed", "pending", "abandoned"]) {
    const h = harness();
    const result = await handoffCharge(h, `ref_handoff_${status}`, { status });
    assert.equal(result.ok, false);
    noSideEffects(h);
  }
});

await test("a transaction Paystack cannot verify never fulfils", async () => {
  const h = harness();
  const result = await fulfillPaystackExternalCharge({
    reference: "ref_unverified",
    admin: h.admin,
    deps: h.deps,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.equal(h.calls.verify, 1);
  noSideEffects(h);
  assert.equal(h.admin.tables.transactions.length, 0);
});

await test("a verified record for a different reference is rejected", async () => {
  const h = harness();
  const result = await fulfillPaystackExternalCharge({
    reference: "ref_wanted",
    verifiedOverride: verifiedFor("ref_other"),
    admin: h.admin,
    deps: h.deps,
  });
  assert.equal(result.ok, false);
  noSideEffects(h);
});

await test("incorrect price or currency never fulfils, even with correct page evidence", async () => {
  const cases = [
    { amount: SOFTWARE.expectedAmountKobo },
    { amount: MASTER.expectedAmountKobo - 100 },
    { amount: MASTER.expectedAmountKobo + 100 },
    { amount: 100 },
    { currency: "USD" },
  ];
  for (const [i, overrides] of cases.entries()) {
    const h = harness();
    const result = await charge(h, `ref_price_${i}`, overrides);
    assert.notEqual(result.ok, true, JSON.stringify(overrides));
    noSideEffects(h);
  }
});

await test("incorrect price never fulfils through the signed handoff or an operator attribution", async () => {
  let h = harness();
  let result = await handoffCharge(h, "ref_handoff_price", { amount: 1_000_000 });
  assert.equal(result.ok, false);
  noSideEffects(h);
  h = harness();
  result = await handoffCharge(h, "ref_handoff_ccy", { currency: "USD" });
  assert.equal(result.ok, false);
  noSideEffects(h);
  h = harness();
  result = await fulfillPaystackExternalCharge({
    reference: "ref_attr_price",
    verifiedOverride: verifiedFor("ref_attr_price", { amount: 1_000_000, metadata: {} }),
    attributedProductKey: MASTER.key,
    admin: h.admin,
    deps: h.deps,
  });
  assert.equal(result.ok, false);
  noSideEffects(h);
});

// ---------------------------------------------------------------------------
await test("a payment with no product evidence is recorded for attribution and never fulfilled by amount", async () => {
  const h = harness();
  const result = await charge(h, "ref_no_evidence", { metadata: {}, page: null });
  assert.equal(result.handled, true);
  assert.equal(result.ok, false);
  assert.equal(result.permanent, true);
  noSideEffects(h);
  assert.equal(h.admin.tables.transactions.length, 1);
  const row = h.admin.tables.transactions[0];
  assert.equal(row.reference, "ref_no_evidence");
  assert.equal(row.status, "pending");
  assert.equal(row.student_id, null);
  assert.equal(row.paystack_data.fulfillment_status, "attribution_required");
  assert.deepEqual(row.paystack_data.candidate_product_keys, [MASTER.key]);
  assert.equal(row.paystack_data.checkout_email, undefined, "no abandoned-checkout email trigger");
  // Redelivery does not duplicate the record or fulfil.
  await charge(h, "ref_no_evidence", { metadata: {}, page: null });
  assert.equal(h.admin.tables.transactions.length, 1);
  noSideEffects(h);
  // The cron reconcile never fulfils unattributed payments.
  const reconciled = await reconcileHeldExternalPayments({
    admin: h.admin,
    reconcile: async () => { throw new Error("must not run"); },
  });
  assert.equal(reconciled.results.length, 0);
  assert.equal(reconciled.unattributed, 0, "attribution_required rows are not in the reconcile set");
});

await test("an operator attribution fulfils a recorded payment after Paystack verifies the price", async () => {
  const h = harness();
  await charge(h, "ref_attribute_me", { metadata: {}, page: null });
  noSideEffects(h);
  const result = await fulfillPaystackExternalCharge({
    reference: "ref_attribute_me",
    verifiedOverride: verifiedFor("ref_attribute_me", { metadata: {} }),
    attributedProductKey: MASTER.key,
    skipPurchaseTracking: true,
    admin: h.admin,
    deps: h.deps,
  });
  assert.equal(result.ok, true);
  assert.equal(h.admin.tables.transactions.length, 1);
  assert.equal(h.admin.tables.transactions[0].status, "success");
  assert.equal(h.calls.enroll, 1);
  assert.equal(h.calls.email, 1);
});

await test("a ₦14,999 payment from a different named page is not fulfilled and not recorded for the masterclass", async () => {
  const h = harness();
  const result = await charge(h, "ref_other_page", {
    metadata: { referrer: "https://paystack.shop/pay/ai-app" },
  });
  assert.notEqual(result.ok, true);
  noSideEffects(h);
  assert.equal(h.admin.tables.transactions.length, 0);
});

await test("conflicting evidence for two products fails closed", async () => {
  const h = harness();
  const result = await charge(h, "ref_conflict", {
    metadata: { referrer: "https://paystack.shop/pay/ai-ads-masterclass", page_slug: "aiapp" },
  });
  assert.notEqual(result.ok, true);
  noSideEffects(h);
});

// ---------------------------------------------------------------------------
await test("a payment received while the course is Draft is recorded, never discarded, never confirmed", async () => {
  const h = harness({ masterVisibility: "draft" });
  const result = await charge(h, "ref_draft_1");
  assert.equal(result.handled, true);
  assert.equal(result.ok, false, "enrolment is not confirmed");
  noSideEffects(h);
  assert.equal(h.admin.tables.transactions.length, 1);
  const row = h.admin.tables.transactions[0];
  assert.equal(row.reference, "ref_draft_1");
  assert.equal(row.status, "pending", "never marked success");
  assert.equal(row.student_id, null);
  assert.equal(row.amount, MASTER.expectedAmountKobo);
  assert.equal(row.paystack_data.fulfillment_status, "awaiting_course_publish");
  assert.equal(row.paystack_data.product_key, MASTER.key);
  assert.equal(row.paystack_data.checkout_email, undefined);
  // Repeated and concurrent deliveries keep one record.
  await Promise.all([charge(h, "ref_draft_1"), charge(h, "ref_draft_1"), handoffCharge(h, "ref_draft_1")]);
  assert.equal(h.admin.tables.transactions.length, 1);
  noSideEffects(h);
});

await test("a Draft-course handoff payment is recorded with the same guarantees", async () => {
  const h = harness({ masterVisibility: "draft" });
  const result = await handoffCharge(h, "ref_draft_handoff");
  assert.equal(result.ok, false);
  assert.equal(result.permanent, true);
  noSideEffects(h);
  assert.equal(h.admin.tables.transactions[0].paystack_data.fulfillment_status, "awaiting_course_publish");
});

await test("reconcile leaves Draft payments untouched, then fulfils them once after publish", async () => {
  const h = harness({ masterVisibility: "draft" });
  await charge(h, "ref_draft_recon");
  await handoffCharge(h, "ref_draft_recon_2", { customerEmail: "second@example.com" });

  const reconcile = async (reference, options) => {
    const r = await fulfillPaystackExternalCharge({
      reference,
      verifiedOverride: verifiedFor(reference, {
        metadata: {},
        customer: {
          email: reference.endsWith("_2") ? "second@example.com" : "buyer@example.com",
        },
      }),
      attributedProductKey: options.attributedProductKey,
      skipPurchaseTracking: true,
      admin: h.admin,
      deps: h.deps,
    });
    return r.ok
      ? { ok: true, reference, alreadyFulfilled: r.alreadyFulfilled === true }
      : { ok: false, error: r.error, status: r.status };
  };

  const stillDraft = await reconcileHeldExternalPayments({ admin: h.admin, reconcile });
  assert.equal(stillDraft.results.length, 0);
  assert.equal(stillDraft.stillDraft, 2);
  noSideEffects(h);

  h.admin.tables.courses.find((c) => c.id === MASTER.defaultCourseId).visibility = "published";
  const [r1, r2] = await Promise.all([
    reconcileHeldExternalPayments({ admin: h.admin, reconcile }),
    reconcileHeldExternalPayments({ admin: h.admin, reconcile }),
  ]);
  const fulfilledRefs = new Set(
    [...r1.results, ...r2.results].filter((r) => r.ok === true).map((r) => r.reference),
  );
  assert.equal(fulfilledRefs.size, 2, "both held payments reach fulfilled");
  const firstTimeFulfilments = [...r1.results, ...r2.results].filter(
    (r) => r.ok === true && r.alreadyFulfilled !== true,
  );
  assert.ok(firstTimeFulfilments.length <= 2, "no payment is first-fulfilled twice");
  assert.equal(h.calls.enroll, 2);
  assert.equal(h.calls.email, 2);
  assert.equal(h.admin.tables.enrollments.length, 2);
  assert.ok(h.admin.tables.transactions.every((t) => t.status === "success"));

  const third = await reconcileHeldExternalPayments({ admin: h.admin, reconcile });
  assert.equal(third.results.length, 0, "nothing left to reconcile");
  assert.equal(h.calls.enroll, 2);
  assert.equal(h.calls.email, 2);
});

await test("a held Draft payment that Paystack no longer verifies is not fulfilled", async () => {
  const h = harness({ masterVisibility: "draft" });
  await charge(h, "ref_draft_unverified");
  h.admin.tables.courses.find((c) => c.id === MASTER.defaultCourseId).visibility = "published";
  const result = await fulfillPaystackExternalCharge({
    reference: "ref_draft_unverified",
    attributedProductKey: MASTER.key,
    admin: h.admin,
    deps: h.deps, // verifyTransaction returns null
  });
  assert.equal(result.ok, false);
  noSideEffects(h);
  assert.equal(h.admin.tables.transactions[0].status, "pending");
});

await test("purchase status never reports paid for a held payment and exposes its state", async () => {
  const { computePurchaseStatus } = await import(ts("lib/purchase-status.ts"));
  for (const held of ["awaiting_course_publish", "attribution_required"]) {
    const result = computePurchaseStatus({
      transaction: {
        status: "pending",
        course_id: MASTER.defaultCourseId,
        paystack_data: {
          source: "paystack_payment_page",
          product_key: held === "attribution_required" ? MASTER.key : MASTER.key,
          fulfillment_status: held,
        },
      },
      enrolled: false,
      siteBaseUrl: "https://example.test",
    });
    assert.equal(result.status, "pending");
    assert.equal(result.enrolled, false);
    assert.equal(result.emailSent, false);
    assert.equal(result.fulfillment, held);
    assert.equal(result.product, undefined, "no course link before enrolment");
  }
});

await test("a failed course query is retryable and never reported as course not found", async () => {
  const h = harness();
  h.admin.faults.courses = { message: "This operation was aborted", code: "" };
  const failed = await charge(h, "ref_course_query_down");
  assert.equal(failed.ok, false);
  assert.equal(failed.permanent, false, "query failure must stay retryable");
  assert.equal(failed.status, 503);
  assert.ok(!/not found/i.test(failed.error), "must not claim the course is missing");
  noSideEffects(h);

  delete h.admin.faults.courses;
  const retried = await charge(h, "ref_course_query_down");
  assert.equal(retried.ok, true, "the retry fulfils once the query works");
  assert.equal(h.calls.enroll, 1);
  assert.equal(h.calls.email, 1);
  assert.equal(h.calls.track, 1);
  const again = await charge(h, "ref_course_query_down");
  assert.equal(again.ok, true);
  assert.equal(h.calls.enroll, 1, "no duplicate enrolment");
  assert.equal(h.calls.track, 1, "no duplicate Purchase");
});

await test("reconcile counts a failed course query as a lookup failure, not as Draft", async () => {
  const h = harness({ masterVisibility: "draft" });
  await handoffCharge(h, "ref_recon_lookup_1");
  h.admin.tables.courses.find((c) => c.id === MASTER.defaultCourseId).visibility = "published";
  h.admin.faults.courses = { message: "This operation was aborted" };
  let reconcileCalls = 0;
  const reconcile = async () => { reconcileCalls += 1; return { ok: true }; };
  const out = await reconcileHeldExternalPayments({ admin: h.admin, reconcile });
  assert.equal(out.stillDraft, 0, "a published course must not be reported as Draft");
  assert.equal(out.lookupFailed, 1);
  assert.equal(reconcileCalls, 0);
  noSideEffects(h);
});

await test("two courses with the product title are not silently treated as no course", async () => {
  const h = harness();
  h.admin.tables.courses = h.admin.tables.courses.filter((c) => c.id !== MASTER.defaultCourseId);
  h.admin.tables.courses.push(
    { id: "dup-a", title: MASTER.title, visibility: "published" },
    { id: "dup-b", title: MASTER.title, visibility: "published" },
  );
  const r = await charge(h, "ref_dup_title");
  assert.equal(r.ok, false);
  assert.equal(r.permanent, false);
  noSideEffects(h);
});

await test("reconcile sends a Purchase owed by a recovery run exactly once", async () => {
  const h = harness();
  // Recovery fulfilled the buyer but skipped tracking (old behaviour).
  const recovered = await fulfillPaystackExternalCharge({
    reference: "ref_owed_purchase",
    verifiedOverride: verifiedFor("ref_owed_purchase"),
    skipPurchaseTracking: true,
    admin: h.admin,
    deps: h.deps,
  });
  assert.equal(recovered.ok, true);
  assert.equal(h.calls.track, 0);
  assert.equal(h.calls.email, 1);

  const reconcile = async (reference, options) => {
    const r = await fulfillPaystackExternalCharge({
      reference,
      verifiedOverride: verifiedFor(reference),
      attributedProductKey: options.attributedProductKey,
      skipPurchaseTracking: options.trackPurchase !== true,
      admin: h.admin,
      deps: h.deps,
    });
    return r.ok ? { ok: true, reference } : { ok: false, error: r.error };
  };
  await reconcileHeldExternalPayments({ admin: h.admin, reconcile });
  assert.equal(h.calls.track, 1, "the owed Purchase is sent");
  assert.equal(h.calls.email, 1, "no second access email");
  assert.equal(h.calls.enroll, 1, "no second enrolment");
  assert.ok(h.admin.tables.transactions[0].paystack_data.purchase_tracking_sent_at);

  await reconcileHeldExternalPayments({ admin: h.admin, reconcile });
  assert.equal(h.calls.track, 1, "never sent twice");
});

await test("reconcile does not replay Purchase for payments older than 7 days", async () => {
  const h = harness();
  await fulfillPaystackExternalCharge({
    reference: "ref_old_sale",
    verifiedOverride: verifiedFor("ref_old_sale"),
    skipPurchaseTracking: true,
    admin: h.admin,
    deps: h.deps,
  });
  h.admin.tables.transactions[0].created_at = new Date(Date.now() - 8 * 86_400_000).toISOString();
  let calls = 0;
  await reconcileHeldExternalPayments({ admin: h.admin, reconcile: async () => { calls += 1; return { ok: true }; } });
  assert.equal(calls, 0);
  assert.equal(h.calls.track, 0);
});

// ---------------------------------------------------------------------------
await test("bundle: a ₦19,999 profit-kit payment enrols BOTH courses, one Purchase, tx stays on the Masterclass", async () => {
  const h = harness();
  const result = await bundleCharge(h, "ref_bundle_1");
  assert.equal(result.ok, true);
  assert.equal(result.productKey, BUNDLE.key);
  assert.equal(result.courseId, MASTER.defaultCourseId, "the result reports the primary course");
  const enrolledCourses = h.admin.tables.enrollments.map((e) => e.course_id).sort();
  assert.deepEqual(enrolledCourses, [MASTER.defaultCourseId, KIT_COURSE_ID].sort());
  assert.equal(h.calls.track, 1, "Meta Purchase fires exactly once per payment");
  assert.deepEqual(
    [...h.calls.emailCourses].sort(),
    [MASTER.defaultCourseId, KIT_COURSE_ID].sort(),
    "one access email per granted course",
  );
  const tx = h.admin.tables.transactions[0];
  assert.equal(tx.status, "success");
  assert.equal(tx.course_id, MASTER.defaultCourseId, "transaction row keeps the primary course");
  assert.equal(tx.amount, BUNDLE.expectedAmountKobo);
  assert.equal(tx.paystack_data.product_key, BUNDLE.key);
});

await test("bundle: the same reference processed twice creates no duplicate enrolments or events", async () => {
  const h = harness();
  const first = await bundleCharge(h, "ref_bundle_twice");
  assert.equal(first.ok, true);
  const second = await bundleCharge(h, "ref_bundle_twice");
  assert.equal(second.ok, true);
  assert.equal(second.alreadyFulfilled, true);
  assert.equal(h.admin.tables.enrollments.length, 2, "still exactly one enrolment per course");
  assert.equal(h.calls.enroll, 2, "no enrolment is re-attempted");
  assert.equal(h.calls.email, 2);
  assert.equal(h.calls.track, 1, "no second Purchase");
});

await test("bundle: a student who already owns the Masterclass gains only the Kit enrolment", async () => {
  const h = harness();
  const first = await charge(h, "ref_mc_then_bundle");
  assert.equal(first.ok, true);
  assert.equal(h.admin.tables.enrollments.length, 1);
  const second = await bundleCharge(h, "ref_bundle_upgrade");
  assert.equal(second.ok, true);
  const masterclassRows = h.admin.tables.enrollments.filter((e) => e.course_id === MASTER.defaultCourseId);
  const kitRows = h.admin.tables.enrollments.filter((e) => e.course_id === KIT_COURSE_ID);
  assert.equal(masterclassRows.length, 1, "no duplicate Masterclass enrolment");
  assert.equal(kitRows.length, 1, "the Kit enrolment is granted");
  assert.equal(masterclassRows[0].student_id, kitRows[0].student_id, "same student");
  assert.equal(h.calls.track, 2, "one Purchase per payment, never more");
  const bundleTx = h.admin.tables.transactions.find((t) => t.reference === "ref_bundle_upgrade");
  assert.equal(bundleTx.course_id, MASTER.defaultCourseId);
  assert.equal(bundleTx.status, "success");
});

await test("bundle regression: a ₦14,999 masterclass payment still enrols ONLY the Masterclass", async () => {
  const h = harness();
  const result = await charge(h, "ref_mc_only_regression");
  assert.equal(result.ok, true);
  assert.equal(result.productKey, MASTER.key);
  assert.deepEqual(
    h.admin.tables.enrollments.map((e) => e.course_id),
    [MASTER.defaultCourseId],
  );
  assert.equal(h.calls.email, 1);
  assert.equal(h.calls.track, 1);
});

await test("bundle: a ₦19,999 payment carrying the ₦14,999 page slug is rejected with no enrolment", async () => {
  const h = harness();
  const result = await bundleCharge(h, "ref_bundle_mismatch", {
    metadata: { referrer: "https://paystack.shop/pay/ai-ads-masterclass" },
  });
  assert.notEqual(result.ok, true);
  noSideEffects(h);
  assert.equal(h.admin.tables.transactions.length, 0, "mismatched evidence is not recorded as a bundle sale");
});

await test("bundle: identification also works from the raw page slug alone", async () => {
  const h = harness();
  const result = await bundleCharge(h, "ref_bundle_slug", {
    metadata: {},
    page: { slug: "ai-ads-masterclass-profit-kit" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.productKey, BUNDLE.key);
  assert.equal(h.admin.tables.enrollments.length, 2);
});

// ---------------------------------------------------------------------------
await test("agency: a ₦29,999 agency-program payment enrols Agency plus Vault bonus, one Purchase", async () => {
  const h = harness();
  const result = await agencyCharge(h, "ref_agency_1");
  assert.equal(result.ok, true);
  assert.equal(result.productKey, AGENCY.key);
  assert.equal(result.courseId, AGENCY.defaultCourseId);
  assert.deepEqual(
    h.admin.tables.enrollments.map((e) => e.course_id),
    [AGENCY.defaultCourseId, VAULT.defaultCourseId],
    "Agency plus Vault, no Masterclass or Kit",
  );
  assert.equal(h.calls.enroll, 2);
  assert.deepEqual(h.calls.emailCourses, [AGENCY.defaultCourseId, VAULT.defaultCourseId], "access email per granted course");
  assert.equal(h.calls.track, 1, "Meta Purchase fires exactly once per payment");
  const tx = h.admin.tables.transactions[0];
  assert.equal(tx.status, "success");
  assert.equal(tx.course_id, AGENCY.defaultCourseId);
  assert.equal(tx.amount, AGENCY.expectedAmountKobo);
  assert.equal(tx.paystack_data.product_key, AGENCY.key);
});

await test("agency: the same reference processed twice creates no duplicate enrolment or events", async () => {
  const h = harness();
  const first = await agencyCharge(h, "ref_agency_twice");
  assert.equal(first.ok, true);
  const second = await agencyCharge(h, "ref_agency_twice");
  assert.equal(second.ok, true);
  assert.equal(second.alreadyFulfilled, true);
  assert.equal(h.admin.tables.enrollments.length, 2);
  assert.equal(h.calls.enroll, 2, "no enrolment is re-attempted");
  assert.equal(h.calls.email, 2, "one access email per granted course, none repeated");
  assert.equal(h.calls.track, 1, "no second Purchase");
});

await test("agency: a ₦29,999 payment carrying the Masterclass page slug is rejected with nothing recorded", async () => {
  const h = harness();
  const result = await agencyCharge(h, "ref_agency_mismatch", {
    metadata: { referrer: "https://paystack.shop/pay/ai-ads-masterclass" },
  });
  assert.notEqual(result.ok, true);
  noSideEffects(h);
  assert.equal(h.admin.tables.transactions.length, 0, "mismatched evidence is not recorded as an agency sale");
});

await test("agency: identification also works from the raw page slug alone", async () => {
  const h = harness();
  const result = await agencyCharge(h, "ref_agency_slug", {
    metadata: {},
    page: { slug: "ai-ad-agency-program" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.productKey, AGENCY.key);
  assert.deepEqual(
    h.admin.tables.enrollments.map((e) => e.course_id),
    [AGENCY.defaultCourseId, VAULT.defaultCourseId],
  );
});

// ---------------------------------------------------------------------------
// Slice A: expanded catalog (Vault, standalone Profit Kit, Agency ₦39,999
// variant, alert-only Done-For-You), unmatched record + owner alert +
// retry, and new-page auto-match by clear name + exact amount.
const chargeFor = (h, reference, product, overrides = {}) =>
  fulfillPaystackExternalCharge({
    reference,
    webhookEvent: "charge.success",
    verifiedOverride: {
      status: "success",
      reference,
      amount: product.expectedAmountKobo,
      currency: "NGN",
      metadata: {},
      customer: { email: "buyer@example.com", first_name: "Ada", last_name: "Obi" },
      page: null,
      plan: null,
      ...overrides,
    },
    admin: h.admin,
    deps: h.deps,
  });

await test("vault: a ₦9,999 done-for-you-vault payment enrols ONLY the Vault course", async () => {
  const h = harness();
  const result = await chargeFor(h, "ref_vault_1", VAULT, {
    metadata: { referrer: "https://paystack.shop/pay/done-for-you-vault" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.productKey, VAULT.key);
  assert.deepEqual(h.admin.tables.enrollments.map((e) => e.course_id), [VAULT.defaultCourseId]);
  assert.equal(h.calls.track, 1);
  assert.equal(h.calls.alerts.length, 0);
});

await test("profit kit: a ₦4,999 payment page named AI Ads Profit Kit enrols ONLY the Kit (title evidence, no slug)", async () => {
  const h = harness();
  h.admin.tables.courses.find((c) => c.id === KIT_COURSE_ID).visibility = "published";
  const result = await chargeFor(h, "ref_kit_1", KIT, {
    page: { slug: "some-new-kit-page", name: "AI Ads Profit Kit" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.productKey, KIT.key);
  assert.deepEqual(h.admin.tables.enrollments.map((e) => e.course_id), [KIT_COURSE_ID]);
  assert.equal(h.calls.track, 1);
});

await test("agency variant: ₦39,999 with the agency slug enrols the same Agency course; ₦29,999 still does", async () => {
  const h = harness();
  const variant = await chargeFor(h, "ref_agency_39999", AGENCY_39999, {
    metadata: { referrer: "https://paystack.shop/pay/ai-ad-agency-program" },
  });
  assert.equal(variant.ok, true);
  assert.equal(variant.productKey, AGENCY_39999.key);
  assert.equal(variant.courseId, AGENCY.defaultCourseId);
  const standard = await agencyCharge(h, "ref_agency_29999_again", {
    customer: { email: "second@example.com" },
  });
  assert.equal(standard.ok, true);
  assert.equal(standard.productKey, AGENCY.key);
  assert.equal(h.admin.tables.enrollments.length, 4);
  assert.equal(h.admin.tables.enrollments.filter((e) => e.course_id === AGENCY.defaultCourseId).length, 2);
  assert.equal(h.admin.tables.enrollments.filter((e) => e.course_id === VAULT.defaultCourseId).length, 2);
});

await test("agency variant: ₦39,999 identified by page name + amount on a new page", async () => {
  const h = harness();
  const result = await chargeFor(h, "ref_agency_name_39999", AGENCY_39999, {
    page: { slug: "agency-offer-january", name: "AI Ad Agency Program" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.productKey, AGENCY_39999.key);
});

await test("agency variant: ₦17,999 student price enrols Agency plus Vault", async () => {
  const h = harness();
  const result = await chargeFor(h, "ref_agency_17999", AGENCY_17999, {
    metadata: { referrer: "https://paystack.shop/pay/ai-ad-agency-program" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.productKey, AGENCY_17999.key);
  assert.deepEqual(h.admin.tables.enrollments.map((e) => e.course_id), [AGENCY.defaultCourseId, VAULT.defaultCourseId]);
});

await test("profit kit: bare ₦4,999 amount-only payment enrols Profit Kit", async () => {
  const h = harness();
  h.admin.tables.courses.find((c) => c.id === KIT_COURSE_ID).visibility = "published";
  const result = await chargeFor(h, "ref_kit_4999_bare", KIT, { metadata: {}, page: null });
  assert.equal(result.ok, true);
  assert.equal(result.productKey, KIT.key);
  assert.deepEqual(h.admin.tables.enrollments.map((e) => e.course_id), [KIT_COURSE_ID]);
});

await test("done-for-you: a ₦200,000 payment is recorded no-enrolment and owner-alerted, never enrolled", async () => {
  const h = harness();
  const result = await chargeFor(h, "ref_dfy_1", DFY, {
    metadata: { referrer: "https://paystack.shop/pay/done-for-you-business" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.alertOnly, true);
  assert.equal(result.courseId, null);
  assert.equal(result.studentId, null);
  noSideEffects(h);
  assert.equal(h.admin.tables.transactions.length, 0, "no course transaction row");
  assert.equal(h.admin.tables.unmatched_paystack_payments.length, 1);
  const row = h.admin.tables.unmatched_paystack_payments[0];
  assert.equal(row.status, "no_enrolment");
  assert.equal(row.product_key, DFY.key);
  assert.equal(row.amount_kobo, 20_000_000);
  assert.equal(h.calls.alerts.length, 1, "owner alerted in the same run");
  assert.equal(h.calls.alerts[0].status, "no_enrolment");
  // Redelivery: still one record, no second alert inside 24h, still no enrolment.
  const again = await chargeFor(h, "ref_dfy_1", DFY, {
    metadata: { referrer: "https://paystack.shop/pay/done-for-you-business" },
  });
  assert.equal(again.ok, true);
  assert.equal(h.admin.tables.unmatched_paystack_payments.length, 1);
  assert.equal(h.calls.alerts.length, 1);
  noSideEffects(h);
});

await test("new page auto-match: unknown slug with a clear product name and exact amount enrols", async () => {
  const h = harness();
  const result = await chargeFor(h, "ref_new_page_vault", VAULT, {
    page: { slug: "vault-january-offer", name: "Done For You Sales Vault" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.productKey, VAULT.key);
  assert.deepEqual(h.admin.tables.enrollments.map((e) => e.course_id), [VAULT.defaultCourseId]);
});

await test("unclear new page: name matches one product but amount matches another is recorded + alerted, never enrolled", async () => {
  const h = harness();
  const result = await chargeFor(h, "ref_unclear_page", BUNDLE, {
    page: { slug: "kit-special", name: "AI Ads Profit Kit" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.unmatched, true);
  noSideEffects(h);
  assert.equal(h.admin.tables.unmatched_paystack_payments.length, 1);
  assert.equal(h.admin.tables.unmatched_paystack_payments[0].status, "unmatched");
  assert.equal(h.admin.tables.unmatched_paystack_payments[0].reason, "named_product_amount_mismatch");
  assert.equal(h.calls.alerts.length, 1);
});

await test("unknown amount and name: recorded + owner-alerted in the same run, retried on reconcile", async () => {
  const h = harness();
  const result = await chargeFor(h, "ref_unknown_7777", VAULT, {
    amount: 777_700,
    page: { slug: "mystery-page", name: "Mystery Offer" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.unmatched, true);
  noSideEffects(h);
  const row = h.admin.tables.unmatched_paystack_payments[0];
  assert.equal(row.reason, "unknown_amount");
  assert.equal(row.page_slug, "mystery-page");
  assert.equal(h.calls.alerts.length, 1);
  // Reconcile retries it; still unmatched, so it stays open with no new alert inside 24h.
  let retries = 0;
  const reconciled = await reconcileHeldExternalPayments({
    admin: h.admin,
    reconcile: async (reference) => {
      retries += 1;
      return chargeFor(h, reference, VAULT, {
        amount: 777_700,
        page: { slug: "mystery-page", name: "Mystery Offer" },
      }).then((r) => ({ ok: r.ok === true, reference }));
    },
  });
  assert.equal(retries, 1);
  assert.equal(reconciled.unmatchedRetried, 1);
  assert.equal(reconciled.unmatchedResolved, 0);
  assert.equal(h.admin.tables.unmatched_paystack_payments[0].status, "unmatched");
  assert.equal(h.admin.tables.unmatched_paystack_payments[0].retry_count, 1);
  assert.equal(h.calls.alerts.length, 1, "re-alert is capped at once per 24h");
});

await test("unmatched retry resolves once the payment can be matched and enrolled", async () => {
  const h = harness();
  const first = await chargeFor(h, "ref_vault_no_evidence", VAULT, { metadata: {}, page: null });
  assert.equal(first.ok, false);
  assert.equal(h.admin.tables.unmatched_paystack_payments.length, 1);
  noSideEffects(h);
  const reconciled = await reconcileHeldExternalPayments({
    admin: h.admin,
    reconcile: async (reference) => {
      const r = await chargeFor(h, reference, VAULT, {
        page: { slug: "done-for-you-vault", name: "The Done-For-You Sales Vault" },
      });
      return { ok: r.ok === true, reference };
    },
  });
  assert.equal(reconciled.unmatchedResolved, 1);
  assert.deepEqual(h.admin.tables.enrollments.map((e) => e.course_id), [VAULT.defaultCourseId]);
  assert.equal(h.admin.tables.unmatched_paystack_payments[0].status, "resolved");
});

await test("foreign-brand payment is neither recorded nor alerted", async () => {
  const h = harness();
  const result = await chargeFor(h, "ref_leadthur_1", VAULT, {
    amount: 5_000_000,
    metadata: { product: "leadthur", source: "leadthur_checkout" },
  });
  assert.equal(result.handled, false);
  noSideEffects(h);
  assert.equal(h.admin.tables.unmatched_paystack_payments.length, 0);
  assert.equal(h.calls.alerts.length, 0);
});

await test("backfill selection: catalog amounts first, unknown charges included, settled/native/no-enrolment skipped", async () => {
  const rows = [
    { reference: "r_unknown", status: "success", amount: 777_700, currency: "NGN" },
    { reference: "r_vault", status: "success", amount: VAULT.expectedAmountKobo, currency: "NGN" },
    { reference: "r_settled", status: "success", amount: MASTER.expectedAmountKobo, currency: "NGN" },
    { reference: "r_native", status: "success", amount: 1_234_500, currency: "NGN" },
    { reference: "r_dfy_done", status: "success", amount: DFY.expectedAmountKobo, currency: "NGN" },
    { reference: "r_foreign", status: "success", amount: 5_000_000, currency: "NGN", metadata: { product: "leadthur" } },
    { reference: "r_failed", status: "failed", amount: VAULT.expectedAmountKobo, currency: "NGN" },
  ];
  const existing = [
    {
      reference: "r_settled",
      status: "success",
      paystack_data: { source: "paystack_payment_page", product_key: MASTER.key, fulfillment_status: "email_sent" },
    },
    { reference: "r_native", status: "pending", paystack_data: { checkout_email: "buyer@example.com" } },
  ];
  const picked = selectBackfillCandidates(rows, existing, new Set(["r_dfy_done"]), 10);
  assert.deepEqual(picked.map((r) => r.reference), ["r_vault", "r_unknown"]);
});

// ---------------------------------------------------------------------------
console.log(`\n${passed} payment integrity tests passed`);
if (process.exitCode) process.exit(process.exitCode);
