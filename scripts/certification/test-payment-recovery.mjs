#!/usr/bin/env node
/**
 * Payment recovery (exact 3-email): failed and abandoned Paystack checkout recovery.
 * Runs the real engine against an in-memory query fake with the current
 * recovery-group product identity and uniqueness rules.
 * Run: npm run test:payment-recovery
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ts = (rel) => pathToFileURL(join(root, rel)).href;
const src = (rel) => readFileSync(join(root, rel), "utf8");

const engine = await import(ts("lib/payment-recovery/engine.ts"));
const { readRecoveryConfig, formatNaira, clampToSendWindow, recoveryPaymentUrl } = await import(ts("lib/payment-recovery/config.ts"));
const { classifyVerification } = await import(ts("lib/payment-recovery/status.ts"));
const { verifySvixSignature } = await import(ts("lib/payment-recovery/svix.ts"));
const { computeRecoveryAnalytics } = await import(ts("lib/payment-recovery/analytics.ts"));

const COURSE = "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb";
const PRICE = 1_499_900;
const MIN = 60_000;
const HOUR = 60 * MIN;

/* ------------------------------------------------------------------------ */
/* In-memory Supabase fake                                                   */
/* ------------------------------------------------------------------------ */
const UNIQUE = {
  payment_recovery_groups: [
    (r) => (r.is_open ? `open:${r.customer_email.toLowerCase()}:${r.product_type ?? "course"}:${r.product_id ?? r.course_id}` : null),
    (r) => `bank:${r.bank_reference}`,
    (r) => `tok:${r.retry_token}`,
  ],
  payment_recovery_attempts: [(r) => `ref:${r.reference}`],
  payment_recovery_messages: [
    (r) => `step:${r.group_id}:${r.step}:${r.manual_seq ?? 0}`,
    (r) => (r.resend_id ? `rid:${r.resend_id}` : null),
  ],
  payment_recovery_bank_confirmations: [(r) => (r.status === "confirmed" ? `conf:${r.group_id}` : null)],
  payment_recovery_suppressions: [(r) => `email:${r.email}`],
  payment_recovery_webhook_events: [(r) => `id:${r.id}`],
};
const DEFAULTS = {
  payment_recovery_groups: { recovery_status: "none", is_open: true, emails_sent: 0, failed_at: null, abandoned_at: null, next_message_at: null, initial_sent_at: null, last_email_at: null, last_email_step: null, customer_name: null, customer_phone: null, student_id: null, failure_reason: null },
  payment_recovery_attempts: { verify_count: 0, verify_failures: 0 },
  payment_recovery_messages: { manual_seq: 0, retry_count: 0, resend_id: null },
};

function createDb(clock) {
  const tables = {};
  let seq = 0;
  const t = (name) => (tables[name] ??= []);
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
      if (!k) continue;
      if (t(table).some((r) => r !== ignore && key(r) === k)) return true;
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
        row.id ??= `${table.slice(17, 21)}_${++seq}`;
        row.created_at ??= new Date(clock.now).toISOString();
        if (violates(table, row)) return { data: null, error: { code: "23505", message: "duplicate key value" } };
        rows.push(row);
        return { data: st.want ? [{ ...row }] : null, error: null };
      }
      if (st.op === "update") {
        const hit = rows.filter(match);
        for (const row of hit) {
          const next = { ...row, ...st.payload };
          if (violates(table, next, row)) return { data: null, error: { code: "23505", message: "duplicate key value" } };
          Object.assign(row, st.payload);
        }
        return { data: st.want ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      if (st.op === "delete") {
        tables[table] = rows.filter((r) => !match(r));
        return { data: null, error: null };
      }
      let hit = rows.filter(match).map((r) => ({ ...r }));
      if (st.order) hit.sort((a, b) => String(a[st.order]).localeCompare(String(b[st.order])));
      if (st.max != null) hit = hit.slice(0, st.max);
      return { data: hit, error: null };
    }
    const api = {
      insert(p) { st.op = "insert"; st.payload = p; return api; },
      update(p) { st.op = "update"; st.payload = p; return api; },
      delete() { st.op = "delete"; return api; },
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

/* ------------------------------------------------------------------------ */
/* Harness                                                                   */
/* ------------------------------------------------------------------------ */
function harness({ verify, product, enabled = true, env, startAt } = {}) {
  const opts = { env };
  const clock = { now: Date.parse(startAt ?? "2026-11-24T10:00:00Z") };
  const db = createDb(clock);
  const calls = { fulfil: [], externalFulfil: [], emails: [], bankFulfil: 0, init: [], pendingTx: [] };
  const paid = new Set(); // email:course paid outside the group
  let refN = 0;
  const deps = {
    now: () => clock.now,
    config: { ...readRecoveryConfig({ PAYMENT_RECOVERY_WINDOW_START_MINUTES: "0", PAYMENT_RECOVERY_WINDOW_END_MINUTES: "1440", ...(opts.env ?? {}) }), enabled },
    siteUrl: "https://www.digitalskillx.com",
    randomToken: (bytes) => crypto.randomBytes(bytes).toString("hex"),
    newReference: () => `dsx_retry_${++refN}`,
    verify: async (ref) => verify(ref, clock.now),
    completePaidCheckout: async (ref) => {
      calls.fulfil.push(ref);
      return { ok: true };
    },
    isAlreadyPaid: async (g) => (paid.has(`${g.customer_email}:${g.course_id}`) ? { matched: "transaction" } : null),
    sendEmail: async (p) => {
      calls.emails.push(p);
      return { messageId: `re_${calls.emails.length}` };
    },
    loadProduct: async () => product ?? { title: "AI Ads Automation Masterclass", priceKobo: PRICE, available: true },
    createPendingTransaction: async (p) => { calls.pendingTx.push(p.reference); },
    initializePaystack: async (p) => {
      calls.init.push(p);
      return { authorizationUrl: `https://checkout.paystack.com/${p.reference}` };
    },
    fulfilBankTransfer: async () => { calls.bankFulfil += 1; return { ok: true }; },
  };
  const advance = (ms) => { clock.now += ms; };
  const start = (ref, email = "ada@example.com") =>
    engine.registerCheckoutAttempt(db, deps, {
      reference: ref, email, fullName: "Ada Obi", phone: "08030000000",
      courseId: COURSE, productTitle: "AI Ads Automation Masterclass", amountKobo: PRICE,
    });
  const cycle = () => engine.runRecoveryCycle(db, deps);
  const group = () => db.t("payment_recovery_groups")[0];
  return { db, deps, calls, clock, advance, start, cycle, group, paid, now: () => clock.now };
}

async function failThenEmail(h) {
  h.advance(10 * MIN);
  await h.cycle(); // Paystack confirms failure
  h.advance(31 * MIN);
  await h.cycle(); // initial email after the 30-minute delay
  assert.equal(h.calls.emails.length, 1);
}

const ok = (status, extra = {}) => ({ kind: "ok", status, amount: PRICE, currency: "NGN", ...extra });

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

/* ------------------------------------------------------------------------ */
await test("payment_link rules: course/bundle /ai-ad/ recoveryN, vault/agency live Paystack", async () => {
  assert.equal(
    recoveryPaymentUrl({ amountKobo: 1_499_900, emailNumber: 1, productTitle: "AI Ads Automation Masterclass", courseId: COURSE }),
    "https://aimoneycode.com.ng/ai-ad/?utm_source=email&utm_medium=recovery&utm_content=recovery1",
  );
  assert.equal(
    recoveryPaymentUrl({ amountKobo: 1_999_900, emailNumber: 14, productTitle: "AI Ads Automation Masterclass plus AI Ads Profit Kit", productContext: { external_product_key: "ai-ads-masterclass-profit-kit" } }),
    "https://aimoneycode.com.ng/ai-ad/?utm_source=email&utm_medium=recovery&utm_content=recovery14",
  );
  assert.equal(
    recoveryPaymentUrl({ amountKobo: 999_900, emailNumber: 1, productTitle: "The Done-For-You Sales Vault" }),
    "https://paystack.shop/pay/done-for-you-vault",
  );
  assert.equal(
    recoveryPaymentUrl({ amountKobo: 2_999_900, emailNumber: 1, productTitle: "AI Ad Agency Program" }),
    "https://paystack.shop/pay/ai-ad-agency-program",
  );
  assert.equal(
    recoveryPaymentUrl({ amountKobo: 3_999_900, emailNumber: 1, productTitle: "AI Ad Agency Program" }),
    "https://paystack.shop/pay/ai-ad-agency-program-public",
  );
  // A different ₦14,999 product is not sent to the Masterclass page.
  assert.match(
    recoveryPaymentUrl({ amountKobo: 1_499_900, emailNumber: 2, productTitle: "Build Software With AI" }),
    /complete-your-payment\/\?utm_source=email&utm_campaign=payment_recovery&utm_content=recovery2$/,
  );
});

/* ------------------------------------------------------------------------ */
await test("1. successful payment: fulfils once, no recovery email", async () => {
  const h = harness({ verify: () => ok("success") });
  await h.start("ref_ok");
  h.advance(11 * MIN);
  await h.cycle();
  assert.deepEqual(h.calls.fulfil, ["ref_ok"], "existing success flow runs once");
  assert.equal(h.group().payment_status, "successful");
  assert.equal(h.group().is_open, false);
  assert.equal(h.group().recovery_status, "cancelled", "paid without recovery is not counted as recovered");
  // webhook also reports success, and more cycles run
  await engine.markPaidByReference(h.db, h.deps, "ref_ok");
  h.advance(3 * 24 * HOUR);
  await h.cycle();
  assert.equal(h.calls.fulfil.length, 1, "no second fulfilment (no second Meta Purchase)");
  assert.equal(h.calls.emails.length, 0, "no recovery email");
});

await test("2. confirmed failed payment: Email 1 after 30 minutes — approved letter, payment page link and WhatsApp footer", async () => {
  const h = harness({ verify: () => ok("failed", { gatewayResponse: "Declined" }) });
  await h.start("ref_fail");
  h.advance(10 * MIN);
  await h.cycle();
  assert.equal(h.group().payment_status, "failed");
  assert.equal(h.calls.emails.length, 0, "not sent at the moment of failure");
  h.advance(29 * MIN);
  await h.cycle();
  assert.equal(h.calls.emails.length, 0, "not before the 30-minute delay");
  h.advance(1 * MIN);
  await h.cycle();
  assert.equal(h.calls.emails.length, 1);
  const e = h.calls.emails[0];
  assert.equal(e.subject, "Ada, did something go wrong?");
  assert.match(e.html, /Your payment didn&#39;t go through\. Here&#39;s how to finish in a minute\./, "hidden preheader carries the preview text");
  assert.match(e.html, /Hi Ada,/);
  assert.match(e.html, /I noticed you started paying for/);
  assert.match(e.html, /complete your payment here/);
  assert.match(e.html, /Finish your payment here: <a href="https:\/\/aimoneycode\.com\.ng\/ai-ad\/\?utm_source=email&amp;utm_medium=recovery&amp;utm_content=recovery1"/, "course Email 1 links to /ai-ad/ with recovery1 UTM");
  assert.doesNotMatch(e.html, /\/api\/payment-recovery\/retry/, "no retry-route link in the email");
  assert.match(e.html, /Bamidele<\/p>/);
  assert.doesNotMatch(e.html, /Wema Bank|Autoquicky Limited|0125912341/);
  assert.doesNotMatch(e.html, /PAY ONLINE|OR PAY DIRECTLY|NEED HELP\? CONTACT US ON WHATSAPP|COMPLETE MY PAYMENT|The DigitalSkillX Team/, "the old shell blocks are gone");
  assert.match(e.html, /Questions\? Message me here/);
  assert.match(e.html, /https:\/\/wa\.me\/2349023986992\?text=/);
  const wa = decodeURIComponent(e.html.match(/wa\.me\/2349023986992\?text=([^"&]+)/)[1]);
  assert.match(wa, /AI Ads Automation Masterclass for ₦14,999/);
  assert.match(e.html, /Stop payment reminders/);
  assert.equal(e.idempotencyKey, `payment-recovery/${h.group().id}/initial/0`);
});

await test("3. abandoned checkout: only after the inactivity period and a Paystack check; retry gives a fresh reference", async () => {
  const h = harness({ verify: () => ok("abandoned") });
  await h.start("ref_ab");
  h.advance(10 * MIN);
  await h.cycle();
  assert.equal(h.db.t("payment_recovery_attempts")[0].status, "awaiting_payment", "not abandoned at 10 min");
  assert.equal(h.group().payment_status, "awaiting_payment");
  h.advance(51 * MIN);
  await h.cycle();
  assert.equal(h.group().payment_status, "abandoned");
  assert.equal(h.calls.emails.length, 1, "abandoned email after 60 min + verification");
  assert.ok(h.db.t("payment_recovery_attempts")[0].verify_count >= 2, "Paystack was checked");

  const r = await engine.createRetryCheckout(h.db, h.deps, h.group().retry_token);
  assert.equal(r.kind, "redirect");
  assert.equal(h.calls.init[0].amountKobo, PRICE);
  const refs = h.db.t("payment_recovery_attempts").map((a) => a.reference);
  assert.deepEqual(refs, ["ref_ab", "dsx_retry_1"], "old reference kept, new one added");
  assert.equal(h.db.t("payment_recovery_attempts")[1].group_id, h.group().id);
});

await test("3b. certificate and bundle attempts can retry without treating the first course price as the order price", async () => {
  const h = harness({
    verify: () => ok("failed"),
    product: { title: "Learning Path Certificate", priceKobo: 5_000_000, available: true },
  });
  h.deps.loadProduct = async (group) => ({
    title: group.product_title,
    priceKobo: group.product_id === "path-123" ? 750_000 : 2_500_000,
    available: true,
  });
  const captured = await engine.registerCheckoutAttempt(h.db, h.deps, {
    reference: "ref_certificate",
    email: "certificate@example.com",
    fullName: "Cert Buyer",
    courseId: null,
    productType: "certificate",
    productId: "path-123",
    productTitle: "Learning Path Certificate",
    amountKobo: 750_000,
    productContext: {
      learning_path_id: "path-123",
      learning_path_slug: "growth-path",
      callback_path: "/learn/growth-path?payment=success",
    },
  });
  assert.equal(captured.ok, true);
  assert.equal(h.group().product_type, "certificate");
  assert.equal(h.group().product_id, "path-123");
  assert.equal(h.group().course_id, null);
  const retry = await engine.createRetryCheckout(h.db, h.deps, h.group().retry_token);
  assert.equal(retry.kind, "redirect", "certificate retry must not require a course_id");
  assert.equal(h.calls.init[0].amountKobo, 750_000, "retry reloads the current server-side certificate price");
  assert.equal(h.calls.init[0].group.product_type, "certificate");
  assert.equal(h.calls.pendingTx.length, 1);

  const bundle = await engine.registerCheckoutAttempt(h.db, h.deps, {
    reference: "ref_bundle",
    email: "bundle@example.com",
    courseId: "course-primary",
    productType: "bundle",
    productId: "bundle-123",
    productTitle: "Complete Bundle",
    amountKobo: 2_500_000,
    productContext: { bundle_id: "bundle-123", course_ids: ["course-primary", "course-secondary"] },
  });
  assert.equal(bundle.ok, true);
  const bundleRetry = await engine.createRetryCheckout(h.db, h.deps, h.db.t("payment_recovery_groups").find((g) => g.product_id === "bundle-123").retry_token);
  assert.equal(bundleRetry.kind, "redirect");
  assert.equal(h.calls.init[1].amountKobo, 2_500_000, "bundle amount is not replaced by a single course price");
  assert.equal(h.calls.init[1].group.product_type, "bundle");
});

await test("4. pending transaction: never failed, never abandoned, keeps reconciling", async () => {
  const h = harness({ verify: () => ok("pending") });
  await h.start("ref_pend");
  for (let i = 0; i < 12; i++) {
    h.advance(30 * MIN);
    await h.cycle();
  }
  const a = h.db.t("payment_recovery_attempts")[0];
  assert.equal(a.status, "pending");
  assert.ok(a.verify_count >= 3, "still being verified");
  assert.equal(h.group().payment_status, "awaiting_payment");
  assert.equal(h.calls.emails.length, 0);
  // Paystack unreachable is also never a failure
  const h2 = harness({ verify: () => ({ kind: "error", message: "timeout" }) });
  await h2.start("ref_down");
  h2.advance(2 * HOUR);
  await h2.cycle();
  assert.equal(h2.db.t("payment_recovery_attempts")[0].status, "pending");
  assert.equal(h2.db.t("payment_recovery_attempts")[0].verify_failures, 1);
  assert.equal(h2.calls.emails.length, 0);
  assert.equal(classifyVerification({ outcome: { kind: "ok", status: "processing" }, ageMs: 9 * HOUR, abandonAfterMs: 30 * MIN, expectedAmountKobo: PRICE, expectedCurrency: "NGN" }).next, "keep");
});

await test("5. payment after the first recovery email stops all reminders", async () => {
  let mode = "failed";
  const h = harness({ verify: (ref) => (ref.startsWith("dsx_retry") ? ok(mode) : ok("failed")) });
  await h.start("ref_a");
  h.advance(10 * MIN);
  await h.cycle();
  h.advance(61 * MIN);
  await h.cycle();
  assert.equal(h.calls.emails.length, 1);
  await engine.createRetryCheckout(h.db, h.deps, h.group().retry_token);
  mode = "success";
  h.advance(10 * MIN);
  await h.cycle();
  assert.deepEqual(h.calls.fulfil, ["dsx_retry_1"]);
  assert.equal(h.group().recovery_status, "recovered");
  assert.equal(h.group().recovered_after_step, "initial");
  assert.equal(h.group().next_message_at, null);
  h.advance(3 * 24 * HOUR);
  await h.cycle();
  assert.equal(h.calls.emails.length, 1, "no 24h or 48h reminder after payment");
});

await test("6. multiple attempts: one order, one sequence, any success closes it", async () => {
  const h = harness({ verify: (ref) => (ref === "ref_3" ? ok("success") : ok("failed")) });
  await h.start("ref_1");
  await h.start("ref_2");
  assert.equal(h.db.t("payment_recovery_groups").length, 1, "same email + course = one order");
  h.advance(10 * MIN);
  await h.cycle();
  h.advance(3 * HOUR);
  await h.cycle();
  await h.cycle();
  assert.equal(h.calls.emails.length, 1, "one recovery sequence, not one per attempt");
  await h.start("ref_3");
  h.advance(10 * MIN);
  await h.cycle();
  assert.equal(h.db.t("payment_recovery_attempts").length, 3, "all references recorded");
  assert.equal(h.group().payment_status, "successful");
  assert.equal(h.group().recovered_reference, "ref_3");
  // a different product for the same person is a separate order
  await h.db.from("payment_recovery_groups").select("*");
  const other = await engine.registerCheckoutAttempt(h.db, h.deps, {
    reference: "ref_x", email: "ada@example.com", courseId: "9818cf69-4158-40b5-8926-54a3be38f306",
    productTitle: "Build Software", amountKobo: 4_999_900,
  });
  assert.ok(other.ok);
  assert.equal(h.db.t("payment_recovery_groups").length, 2);
});

await test("7. bank transfer claimed: stays pending, no access, no revenue", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_bt");
  await failThenEmail(h);
  const r = await engine.markBankTransferClaimed(h.db, h.deps, h.group().id, "admin_1", "customer sent screenshot");
  assert.ok(r.ok);
  assert.equal(h.group().payment_status, "bank_transfer_pending");
  assert.equal(h.calls.bankFulfil, 0, "no course access");
  h.advance(3 * 24 * HOUR);
  await h.cycle();
  assert.equal(h.calls.emails.length, 1, "reminders paused while the transfer is checked");
  const stats = computeRecoveryAnalytics(h.db.t("payment_recovery_groups"), []);
  assert.equal(stats.revenueKobo, 0);
  assert.equal(stats.bankPending, 1);
});

await test("8. admin-confirmed transfer: audit trail, fulfilment exactly once, reminders stop", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_bc");
  await failThenEmail(h);
  const id = h.group().id;
  const r1 = await engine.confirmBankTransfer(h.db, h.deps, { groupId: id, receivedKobo: PRICE, bankTransactionRef: "WEMA-123456", actorId: "admin_1" });
  assert.ok(r1.ok);
  const r2 = await engine.confirmBankTransfer(h.db, h.deps, { groupId: id, receivedKobo: PRICE, bankTransactionRef: "WEMA-123456", actorId: "admin_1" });
  assert.equal(r2.ok, false, "second confirmation refused");
  assert.equal(h.calls.bankFulfil, 1, "existing enrolment path ran once");
  assert.equal(h.group().payment_status, "bank_transfer_confirmed");
  assert.equal(h.group().recovery_status, "recovered");
  const ev = h.db.t("payment_recovery_events").find((e) => e.kind === "bank_transfer_confirmed");
  assert.equal(ev.actor_id, "admin_1");
  assert.equal(h.db.t("payment_recovery_bank_confirmations").filter((b) => b.status === "confirmed").length, 1);
  h.advance(3 * 24 * HOUR);
  await h.cycle();
  assert.equal(h.calls.emails.length, 1);
  const stats = computeRecoveryAnalytics(h.db.t("payment_recovery_groups"), []);
  assert.equal(stats.bankRevenueKobo, PRICE);
});

await test("9. wrong transfer amount: no full confirmation, under investigation", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_under");
  h.advance(25 * MIN);
  await h.cycle();
  const r = await engine.confirmBankTransfer(h.db, h.deps, { groupId: h.group().id, receivedKobo: 1_000_000, bankTransactionRef: "WEMA-9", actorId: "admin_1" });
  assert.equal(r.ok, false);
  assert.equal(r.status, "investigating");
  assert.equal(h.calls.bankFulfil, 0);
  assert.equal(h.group().payment_status, "bank_transfer_pending");
  assert.equal(h.db.t("payment_recovery_bank_confirmations")[0].status, "investigating");
  const over = await engine.confirmBankTransfer(h.db, h.deps, { groupId: h.group().id, receivedKobo: 2_000_000, bankTransactionRef: "WEMA-10", actorId: "admin_1" });
  assert.equal(over.status, "investigating", "overpayment also needs investigation");
});

await test("10. hard bounce: recorded, address excluded, no endless retries", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_bounce", "nobody@gmail.com");
  await failThenEmail(h);
  const msg = h.db.t("payment_recovery_messages")[0];
  const r = await engine.handleResendEvent(h.db, h.deps, { type: "email.bounced", data: { email_id: msg.resend_id, bounce: { type: "Permanent", message: "Recipient not found" } } });
  assert.ok(r.handled);
  assert.equal(h.db.t("payment_recovery_messages")[0].status, "bounced");
  assert.equal(h.db.t("payment_recovery_suppressions")[0].reason, "hard_bounce");
  assert.equal(h.db.t("email_suppressions")[0].reason, "bounce", "hard bounce also writes global suppression");
  assert.equal(h.group().recovery_status, "suppressed");
  h.advance(3 * 24 * HOUR);
  await h.cycle();
  assert.equal(h.calls.emails.length, 1, "no reminder to a bounced address");
  // a later order from the same address is not emailed either
  const h2 = harness({ verify: () => ok("failed") });
  h2.db.t("payment_recovery_suppressions").push({ email: "nobody@gmail.com", reason: "hard_bounce" });
  await h2.start("ref_b2", "nobody@gmail.com");
  h2.advance(25 * MIN);
  await h2.cycle();
  assert.equal(h2.calls.emails.length, 0);
  // delivered after bounced must not downgrade the status
  await engine.handleResendEvent(h.db, h.deps, { type: "email.delivered", data: { email_id: msg.resend_id } });
  assert.equal(h.db.t("payment_recovery_messages")[0].status, "bounced");
});

await test("11. duplicate webhooks and concurrent jobs: no duplicate email, fulfilment or close", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_dup");
  h.advance(10 * MIN);
  await h.cycle();
  h.advance(61 * MIN);
  await Promise.all([h.cycle(), h.cycle(), h.cycle(), engine.processDueMessages(h.db, h.deps)]);
  assert.equal(h.calls.emails.length, 1, "one initial email under concurrency");
  await Promise.all([
    engine.markPaidByReference(h.db, h.deps, "ref_dup"),
    engine.markPaidByReference(h.db, h.deps, "ref_dup"),
    engine.markPaidByReference(h.db, h.deps, "ref_dup"),
  ]);
  const closes = h.db.t("payment_recovery_events").filter((e) => e.kind === "recovered" || e.kind === "paid");
  assert.equal(closes.length, 1, "group closes once");
  // Resend webhook idempotency table
  const a = await h.db.from("payment_recovery_webhook_events").insert({ id: "msg_1", provider: "resend", event_type: "email.delivered" });
  const b = await h.db.from("payment_recovery_webhook_events").insert({ id: "msg_1", provider: "resend", event_type: "email.delivered" });
  assert.equal(a.error, null);
  assert.equal(b.error.code, "23505");
  assert.match(src("app/api/webhooks/resend/route.ts"), /duplicate: true/);
  // the Paystack webhook keeps its existing success flow and only adds the recovery close
  const wh = src("app/api/webhooks/paystack/route.ts");
  assert.match(wh, /completePaidCheckout\(reference\)/);
  assert.match(wh, /recoveryOnPaymentSucceeded\(admin, reference/);
});

await test("12. security: signatures, secrets, admin guards, server-side price", async () => {
  const secret = `whsec_${Buffer.from("test-secret-key-32-bytes-long!!!").toString("base64")}`;
  const body = JSON.stringify({ type: "email.delivered", data: { email_id: "x" } });
  const ts = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(secret.slice(6), "base64");
  const sig = crypto.createHmac("sha256", key).update(`msg_1.${ts}.${body}`).digest("base64");
  assert.ok(verifySvixSignature({ secret, id: "msg_1", timestamp: ts, signature: `v1,${sig}`, body }));
  assert.equal(verifySvixSignature({ secret, id: "msg_1", timestamp: ts, signature: `v1,${sig}`, body: body + " " }), false, "tampered body");
  assert.equal(verifySvixSignature({ secret, id: "msg_1", timestamp: ts, signature: "v1,AAAA", body }), false, "bad signature");
  assert.equal(verifySvixSignature({ secret, id: "msg_1", timestamp: String(Number(ts) - 3600), signature: `v1,${sig}`, body }), false, "replayed");

  // Customer cannot change amount or product: the retry link carries only a token,
  // and the price comes from the course row, not from the stored order or the URL.
  const h = harness({ verify: () => ok("failed"), product: { title: "AI Ads Automation Masterclass", priceKobo: PRICE, available: true } });
  await h.start("ref_sec");
  h.db.t("payment_recovery_groups")[0].amount_kobo = 100; // tampered row
  const r = await engine.createRetryCheckout(h.db, h.deps, h.group().retry_token);
  assert.equal(r.kind, "redirect");
  assert.equal(h.calls.init[0].amountKobo, PRICE);
  assert.equal((await engine.createRetryCheckout(h.db, h.deps, "short")).kind, "error");
  assert.equal((await engine.createRetryCheckout(h.db, h.deps, "f".repeat(48))).kind, "error");
  // Opening the retry link never grants access
  assert.equal(h.calls.fulfil.length, 0);
  assert.equal(h.calls.bankFulfil, 0);

  // Route guards (static: these routes need the Next runtime)
  assert.match(src("app/api/cron/payment-recovery/route.ts"), /verifyCronSecret\(request\)/);
  const actions = src("app/(admin)/admin/(panel)/payment-recovery/actions.ts");
  const exported = actions.match(/export async function \w+/g) ?? [];
  const guarded = actions.match(/export async function \w+\(formData: FormData\) \{\n  const admin = await requireAdmin\(\);/g) ?? [];
  assert.equal(guarded.length, exported.length, "every admin action calls requireAdmin first");
  assert.doesNotMatch(actions, /payment_status:\s*"successful"/, "admins cannot set successful directly");
  for (const p of ["page.tsx", "[id]/page.tsx", "historical/page.tsx"]) {
    assert.match(src(`app/(admin)/admin/(panel)/payment-recovery/${p}`), /await requireAdmin\(\)/);
  }
  assert.match(src("app/api/admin/payment-recovery/export/route.ts"), /requireAdminApiAuth/);
  assert.match(src("app/api/payment-recovery/retry/route.ts"), /rateLimitedResponse/);
  // The webhook does not mark anything paid from a failed/abandoned event
  assert.match(src("app/api/webhooks/paystack/route.ts"), /recoveryOnChargeHint\(admin, reference\)/);
});

const lagosHour = (ms) => ((new Date(ms).getUTCHours() + 1) % 24) + new Date(ms).getUTCMinutes() / 60;

await test("thirty NGN emails at 30m, 24h, 48h then Days 3-29 9am Lagos", async () => {
  const h = harness({ verify: () => ok("failed"), startAt: "2026-12-20T10:00:00Z" });
  await h.start("ref_three");
  h.advance(10 * MIN);
  await h.cycle();
  const failedAt = h.now();
  const sentAt = [];
  for (let i = 0; i < 32 * 24 * 12; i++) {
    const before = h.calls.emails.length;
    await h.cycle();
    if (h.calls.emails.length > before) sentAt.push(h.now());
    h.advance(5 * MIN);
  }
  assert.equal(h.calls.emails.length, 30, "exactly thirty NGN emails");
  // The queued steps, in order, straight from the message rows.
  const steps = h.db.t("payment_recovery_messages").filter((m) => m.status === "sent").map((m) => m.step);
  assert.deepEqual(steps, ["initial", "followup_3h", "help_12h", "reminder_24h", "reminder_48h", "reminder_72h", "reminder_96h", "reminder_120h", "reminder_144h", "reminder_168h", "reminder_192h", "reminder_216h", "reminder_240h", "reminder_264h", "reminder_288h", "reminder_312h", "reminder_336h", "reminder_360h", "reminder_384h", "reminder_408h", "reminder_432h", "reminder_456h", "reminder_480h", "reminder_504h", "reminder_528h", "reminder_552h", "reminder_576h", "reminder_600h", "reminder_624h", "reminder_648h"]);
  const subjects = h.calls.emails.map((e) => e.subject);
  assert.deepEqual(subjects, ["Ada, did something go wrong?", "the real reason your ads aren't selling", "a few honest answers", "about that ₦74 million screenshot", "why boosting keeps failing you", "everything you get, in one place", "picture Ada for a moment", "\"how do I know this is real?\"", "the maths of waiting", "how AI does the heavy work", "picture Bola's Saturday", "your questions, answered properly", "you're not doing this alone", "can I ask you something?", "what ₦540,000 of value looks like", "the 7 things that kill most ads", "picture Chinedu in Onitsha", "why now is the best time to learn this", "a quick lesson on offers", "the ad copy formula I use", "what happens on your setup call", "if your Page or ad account gets restricted", "picture Funmi and her ebooks", "learn it once, use it forever", "\"I'll just learn it on YouTube\"", "the room you're joining", "a year from now", "3 checks before you spend on any ad", "everything one more time", "my last email about this"]);
  assert.equal(new Set(h.calls.emails.map((e) => e.html)).size, 30, "thirty distinct bodies");
  const keys = h.calls.emails.map((e) => e.idempotencyKey);
  assert.equal(new Set(keys).size, 30, "unique idempotency key per message");
  const offsetsH = [0,24,48,72,96,120,144,168,192,216,240,264,288,312,336,360,384,408,432,456,480,504,528,552,576,600,624,648,672,696];
  const first = sentAt[0];
  assert.ok(first - failedAt >= 30 * MIN && first - failedAt < 35 * MIN, "first email 30 minutes after the verified failure");
  sentAt.forEach((at, i) => {
    const offsetMs = offsetsH[i] * HOUR;
    assert.ok(at - first >= offsetMs - (i >= 3 ? 12 * HOUR : 0) && at - first < offsetMs + 12 * HOUR, `email ${i + 1} sent at its configured offset`);
    const hr = lagosHour(at);
    assert.ok(hr >= 7 && hr < 22, `email ${i + 1} inside the Lagos window (${hr})`);
    if (i) assert.ok(at - sentAt[i - 1] >= 2 * HOUR, "minimum spacing");
    if (i >= 3) assert.equal(lagosHour(at), 9, `email ${i + 1} at 09:00 Lagos`);
    if (i) assert.notEqual(new Date(at + HOUR).toISOString().slice(0, 10), new Date(sentAt[i - 1] + HOUR).toISOString().slice(0, 10), `email ${i + 1} not on the same Lagos day as the previous`);
  });
  assert.deepEqual(readRecoveryConfig({}).sendWindow, { startMinutes: 7 * 60, endMinutes: 22 * 60 });
  assert.deepEqual(readRecoveryConfig({}).bachsSendWindow, { startMinutes: 8 * 60 + 30, endMinutes: 20 * 60 }, "USD sending window is unchanged");
  assert.equal(clampToSendWindow(Date.parse("2026-11-24T05:30:00Z")), Date.parse("2026-11-24T06:00:00Z"), "06:30 Lagos waits for 07:00");
  assert.equal(clampToSendWindow(Date.parse("2026-11-24T21:30:00Z")), Date.parse("2026-11-25T06:00:00Z"), "22:30 Lagos waits until 07:00 next day");
  assert.doesNotMatch(h.calls.emails[0].html, /0125912341|Autoquicky Limited|Wema Bank/);
  // Every email is the plain approved letter: the payment section linking
  // to /ai-ad/ at the CTA, Bamidele sign-off, WhatsApp
  // footer line and the tokenised opt-out last — and none of the old
  // shell or the superseded footer transfer line.
  for (const [i, e] of h.calls.emails.entries()) {
    assert.ok(e.html.includes(`Finish your payment here: <a href="https://aimoneycode.com.ng/ai-ad/?utm_source=email&amp;utm_medium=recovery&amp;utm_content=recovery${i + 1}"`), `email ${i + 1} payment section links to /ai-ad/ with recovery${i + 1} UTM`);
    assert.match(e.html, /complete your payment here/, `email ${i + 1} has the payment anchor text`);
    assert.match(e.html, /You can pay online by card, bank transfer, OPay or USSD, or send a direct transfer to my OPay and WhatsApp me your receipt\./, `email ${i + 1} has the full payment-section sentence`);
    assert.doesNotMatch(e.html, /\/api\/payment-recovery\/retry/, `email ${i + 1} has no retry-route link`);
    assert.match(e.html, /\/api\/payment-recovery\/opt-out\?t=[0-9a-f]{48}/, `email ${i + 1} opt-out still carries the group token`);
    assert.match(e.html, /Questions\? Message me here/, `email ${i + 1} has the WhatsApp footer line`);
    assert.match(e.html, /Stop payment reminders for this order/, `email ${i + 1} has the opt-out line`);
    assert.ok(
      e.html.indexOf("Stop payment reminders for this order") > e.html.indexOf("Finish your payment here"),
      `email ${i + 1} keeps the opt-out after the payment section`,
    );
    assert.doesNotMatch(e.html, /Prefer a direct transfer/, `email ${i + 1} footer no longer carries the old transfer line`);
    assert.doesNotMatch(e.html, /PAY ONLINE|OR PAY DIRECTLY TO OUR ACCOUNT|NEED HELP\? CONTACT US ON WHATSAPP|COMPLETE MY PAYMENT|The DigitalSkillX Team|images\/recovery/, `email ${i + 1} has no old shell blocks or result images`);
  }
  assert.match(h.calls.emails[0].html, /Hi Ada,/);
  assert.match(h.calls.emails[0].html, /finish in a minute/, "email 1 preheader");
  assert.match(h.calls.emails[1].html, /More than 190 people have already joined/, "email 2 copy");
  assert.match(h.calls.emails[2].html, /Will this work for my kind of business/, "email 3 honest answers");
  assert.match(h.calls.emails[13].html, /Can I ask you something/, "email 14 new copy");
  assert.match(h.calls.emails[14].html, /₦540,000/, "email 15 value");
  assert.match(h.calls.emails[23].html, /learn it once, use it forever|renting a skill/, "email 24 copy");
  assert.match(h.calls.emails[29].html, /my last email about the AI Ads Automation Masterclass/, "email 30 final");
  assert.equal(h.group().recovery_status, "completed");
  assert.equal(h.group().is_open, true, "completed groups remain open through the expiry grace period");
});

await test("in-flight NGN groups at final step complete without more emails", async () => {
  for (const lastStep of ["reminder_648h", "final_120h"]) {
    const h = harness({ verify: () => ok("failed") });
    await h.start(`ref_legacy_${lastStep}`);
    await failThenEmail(h);
    const g = h.group();
    Object.assign(g, {
      last_email_step: lastStep,
      emails_sent: 3,
      recovery_status: "in_progress",
      next_message_at: new Date(h.now()).toISOString(),
    });
    const before = h.calls.emails.length;
    await h.cycle();
    assert.equal(h.calls.emails.length, before, `${lastStep} group receives no more emails`);
    assert.equal(g.recovery_status, "completed", `${lastStep} group transitions to completed`);
    assert.ok(g.next_message_at, "completed group retains its expiry time");
  }
});

await test("after downtime overdue emails are spaced, never sent together", async () => {
  const h = harness({ verify: () => ok("failed"), env: { PAYMENT_RECOVERY_WINDOW_START_MINUTES: "510", PAYMENT_RECOVERY_WINDOW_END_MINUTES: "1200" } });
  await h.start("ref_down");
  h.advance(10 * MIN);
  await h.cycle();
  h.advance(61 * MIN);
  await h.cycle();
  assert.equal(h.calls.emails.length, 1);
  h.advance(6 * 24 * HOUR); // app was down for six days
  await h.cycle();
  assert.equal(h.calls.emails.length, 2, "one email per run");
  await h.cycle();
  assert.equal(h.calls.emails.length, 2, "next one waits at least the minimum gap");
});

await test("payment, opt-out and bounce stop the sequence mid-way", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_mid");
  h.advance(10 * MIN);
  await h.cycle();
  h.advance(61 * MIN);
  await h.cycle();
  h.advance(25 * HOUR);
  await h.cycle();
  assert.equal(h.calls.emails.length, 2);
  h.paid.add(`ada@example.com:${COURSE}`);
  h.advance(25 * HOUR);
  await h.cycle();
  assert.equal(h.calls.emails.length, 2, "no email after payment");
  assert.equal(h.group().is_open, false);
});

await test("opt-out stops reminders; already-paid elsewhere closes the order without email", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_opt");
  h.advance(10 * MIN);
  await h.cycle();
  await engine.optOut(h.db, h.deps, h.group().retry_token);
  h.advance(20 * MIN);
  await h.cycle();
  assert.equal(h.calls.emails.length, 0);
  assert.equal(h.group().recovery_status, "opted_out");

  const h2 = harness({ verify: () => ok("failed") });
  await h2.start("ref_paid_elsewhere");
  h2.advance(10 * MIN);
  await h2.cycle();
  h2.paid.add(`ada@example.com:${COURSE}`);
  h2.advance(61 * MIN);
  await h2.cycle();
  assert.equal(h2.calls.emails.length, 0);
  assert.equal(h2.group().is_open, false);
});

await test("feature switch, config defaults and naira formatting", async () => {
  const cfg = readRecoveryConfig({});
  assert.equal(cfg.enabled, false, "off by default");
  assert.equal(cfg.failedDelayMs, 30 * MIN);
  assert.equal(cfg.abandonedDelayMs, 30 * MIN);
  assert.equal(readRecoveryConfig({ PAYMENT_RECOVERY_ENABLED: "true" }).enabled, true);
  assert.equal(formatNaira(PRICE), "₦14,999");
  assert.match(src("app/api/cron/payment-recovery/route.ts"), /deps\.config\.enabled/);
  assert.match(src("app/api/cron/checkout-abandon/route.ts"), /readRecoveryConfig\(\)\.enabled/);
  // amount mismatch on a "success" never fulfils
  const h = harness({ verify: () => ok("success", { amount: 100 }) });
  await h.start("ref_mismatch");
  h.advance(11 * MIN);
  await h.cycle();
  assert.equal(h.calls.fulfil.length, 0);
  assert.equal(h.db.t("payment_recovery_attempts")[0].status, "processing");
});

await test("Payment Page failures and abandons are pulled into recovery, other amounts and paid are not", async () => {
  const { registerPulledRows } = await import(ts("lib/payment-recovery/page-pull-core.ts"));
  const h = harness({ verify: () => ok("failed") });
  const row = (ref, amount, status, email = "page.buyer@example.com") => ({
    reference: ref, status, amount, currency: "NGN",
    customer: { email, first_name: "Page", last_name: "Buyer" },
    metadata: {}, page: { slug: "ai-ads-masterclass", name: "AI Ads Automation Masterclass" },
  });
  const s = await registerPulledRows(h.db, h.deps, [
    row("T_FAIL_1", 1_499_900, "failed"),
    row("T_FAIL_1", 1_499_900, "failed"), // duplicate listing across runs
    row("T_PAID", 1_499_900, "success", "paid@example.com"), // never register a successful transaction
    row("T_OTHER", 777_700, "abandoned", "other@example.com"), // not a catalog price
    { reference: "T_NOEMAIL", amount: 1_499_900, currency: "NGN", customer: {}, page: { slug: "ai-ads-masterclass" } },
  ]);
  assert.equal(h.db.t("payment_recovery_attempts").filter((a) => a.reference === "T_FAIL_1").length, 1, "idempotent by reference");
  assert.equal(h.db.t("payment_recovery_groups").length, 1, "one order, one group");
  assert.equal(h.db.t("payment_recovery_groups")[0].amount_kobo, 1_499_900, "price from the catalog, not the payload");
  assert.ok(s.skipped >= 2);
  h.advance(10 * MIN);
  await h.cycle();
  h.advance(61 * MIN);
  await h.cycle();
  assert.equal(h.calls.emails.length, 1, "pulled failed Payment Page attempt gets the first recovery email");
  assert.equal(h.calls.emails[0].to, "page.buyer@example.com");
});

await test("abandoned Payment Page rows retain their original timestamp and are eligible after 30 minutes", async () => {
  const { registerPulledRows } = await import(ts("lib/payment-recovery/page-pull-core.ts"));
  const h = harness({ verify: () => ok("abandoned") });
  const createdAt = new Date(h.now() - 31 * MIN).toISOString();
  const result = await registerPulledRows(h.db, h.deps, [{
    reference: "T_ABANDONED_PAGE",
    status: "abandoned",
    created_at: createdAt,
    amount: 1_499_900,
    currency: "NGN",
    customer: { email: "abandoned.page@example.com", first_name: "Abandoned", last_name: "Buyer" },
    metadata: {},
    page: { slug: "ai-ads-masterclass", name: "AI Ads Automation Masterclass" },
  }]);
  assert.equal(result.registered, 1);
  assert.equal(h.db.t("payment_recovery_attempts")[0].created_at, createdAt);
  await h.cycle();
  assert.equal(h.calls.emails.length, 1, "verified abandoned Payment Page attempt over 30 minutes old is recovered in this cycle");
  assert.equal(h.calls.emails[0].to, "abandoned.page@example.com");
});

await test("successful Paystack Payment Page verification uses external fulfillment and closes its recovery group", async () => {
  const h = harness({ verify: () => ok("success") });
  h.deps.completeExternalPayment = async (reference, group) => {
    h.calls.externalFulfil.push({ reference, productKey: group.product_context.external_product_key });
    return { ok: true };
  };
  const created = await engine.registerCheckoutAttempt(h.db, h.deps, {
    reference: "T_PAGE_SUCCESS",
    email: "page.success@example.com",
    courseId: COURSE,
    productType: "course",
    productId: COURSE,
    productTitle: "AI Ads Automation Masterclass",
    amountKobo: PRICE,
    productContext: { external_product_key: "ai-ads-automation-masterclass" },
    source: "payment_page",
    verifyImmediately: true,
  });
  assert.equal(created.ok, true);
  await h.cycle();
  assert.deepEqual(h.calls.externalFulfil, [{
    reference: "T_PAGE_SUCCESS",
    productKey: "ai-ads-automation-masterclass",
  }]);
  assert.equal(h.calls.fulfil.length, 0, "must not use local checkout fulfilment for an external Payment Page reference");
  assert.equal(h.group().payment_status, "successful");
  assert.equal(h.group().is_open, false);
});

await test("Payment Page importer preserves gateway source, product attribution and pagination support", async () => {
  const pageCore = src("lib/payment-recovery/page-pull-core.ts");
  const pagePull = src("lib/payment-recovery/page-pull.ts");
  const migration = src("db/migrations/0060_payment_recovery_product_types.sql");
  assert.match(pageCore, /source: "payment_page"/);
  assert.match(pageCore, /external_product_key: product\.key/);
  assert.match(pageCore, /attemptCreatedAt: row\.created_at/);
  assert.match(pagePull, /meta\?\.pageCount/);
  assert.match(pagePull, /MAX_PAGES_PER_STATUS/);
  assert.match(pagePull, /REQUEST_TIMEOUT_MS/);
  assert.match(migration, /payment_recovery_attempts_source_check/);
  assert.match(migration, /'payment_page'/);
});

await test("bank transfer is enabled with the owner's confirmed OPay account", async () => {
  const config = src("lib/payment-recovery/config.ts");
  const template = src("lib/payment-recovery/templates.ts");
  const detail = src("app/(admin)/admin/(panel)/payment-recovery/[id]/page.tsx");
  // The receiving account the old guard waited for is now confirmed by the
  // owner (OPay 9067285890, Bamidele Oyelami) and printed in every email.
  assert.match(config, /bankTransferEnabled: true/);
  assert.match(config, /bankName: "OPay"/);
  assert.match(config, /bankAccountNumber: "9067285890"/);
  assert.match(config, /bankAccountName: "Bamidele Oyelami"/);
  // The approved letters no longer print the account in a shell section:
  // bank transfer is pushed in the letter copy itself, and the template
  // only builds the WhatsApp footer link from the configured business.
  assert.match(template, /whatsappLink\(/, "the email footer renders the configured WhatsApp link");
  assert.doesNotMatch(template, /OR PAY DIRECTLY TO OUR ACCOUNT/, "no OPay shell section in the approved letters");
  assert.doesNotMatch(template, /RECOVERY_BUSINESS\.accountName/);
  assert.doesNotMatch(template, /0125912341/);
  assert.match(detail, /RECOVERY_BUSINESS\.bankTransferEnabled/);
});

await test("native bundle and certificate checkout routes capture recovery context", async () => {
  assert.match(src("lib/commerce-checkout-initialize.ts"), /captureCheckoutAttempt\(/);
  assert.match(src("lib/commerce-checkout-initialize.ts"), /productType: offerId \? "offer" : "bundle"/);
  assert.match(src("lib/learn-certificate-checkout.ts"), /productType: "certificate"/);
  assert.match(src("lib/learn-certificate-checkout.ts"), /currency === "NGN"/);
});

/* ------------------------------------------------------------------------ */
/* False-paid regression suite (production incident DSX-REC-E4A58D)          */
/* ------------------------------------------------------------------------ */

await test("regression B1: abandoned payment cannot become paid — already-owned close keeps Paystack's status", async () => {
  const h = harness({ verify: () => ok("abandoned") });
  // Payment Page attempt imported already aged past the 60-minute abandon
  // window, exactly like production group DSX-REC-E4A58D: it becomes due in
  // the same cycle that creates it.
  const created = await engine.registerCheckoutAttempt(h.db, h.deps, {
    reference: "T_OWNED_PAGE",
    email: "owner@example.com",
    fullName: "Olivia Owner",
    courseId: COURSE,
    productType: "course",
    productId: COURSE,
    productTitle: "AI Ads Automation Masterclass",
    amountKobo: PRICE,
    source: "payment_page",
    verifyImmediately: true,
    attemptCreatedAt: new Date(h.now() - 75 * MIN).toISOString(),
  });
  assert.equal(created.ok, true);
  h.paid.add(`owner@example.com:${COURSE}`); // she bought this course before
  const r = await h.cycle();
  const g = h.group();
  assert.equal(g.payment_status, "abandoned", "Paystack's verified status is never overwritten by association");
  assert.equal(g.recovery_status, "cancelled");
  assert.equal(g.is_open, false);
  assert.equal(g.recovered_reference ?? null, null, "no recovered reference is fabricated");
  assert.equal(g.recovered_amount_kobo ?? null, null, "no recovered amount is fabricated");
  assert.equal(h.calls.emails.length, 0, "ownership still suppresses the recovery email");
  const kinds = h.db.t("payment_recovery_events").map((e) => e.kind);
  assert.ok(!kinds.includes("paid") && !kinds.includes("recovered"), "no paid/recovered event is written");
  const close = h.db.t("payment_recovery_events").find((e) => e.kind === "closed_already_owned");
  assert.ok(close, "the close is recorded as closed_already_owned");
  assert.equal(close.detail.via, "association");
  assert.equal(close.detail.matched, "transaction");
  assert.equal(r.messages.closedAlreadyOwned, 1);
  assert.equal(r.messages.closedPaid, 0);
  const stats = computeRecoveryAnalytics(h.db.t("payment_recovery_groups"), h.db.t("payment_recovery_messages"));
  assert.equal(stats.successful, 0, "analytics: not a successful payment");
  assert.equal(stats.recovered, 0, "analytics: not a recovered order");
  assert.equal(stats.revenueKobo, 0, "analytics: no recovered revenue");
});

await test("regression B2: missing transaction reference cannot establish payment", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_guard");
  await assert.rejects(
    () => engine.markGroupPaid(h.db, h.deps, h.group().id, { via: "paystack", reference: null, amountKobo: PRICE }),
    /without its transaction reference/,
  );
  await assert.rejects(
    () => engine.markGroupPaid(h.db, h.deps, h.group().id, { via: "paystack", reference: "", amountKobo: PRICE }),
    /without its transaction reference/,
  );
  assert.equal(h.group().is_open, true, "the rejected close leaves the group untouched");
  assert.equal(h.group().payment_status, "awaiting_payment");
  assert.ok(!h.db.t("payment_recovery_events").some((e) => e.kind === "paid" || e.kind === "recovered"));
  // A referenced Paystack close still works.
  await engine.markGroupPaid(h.db, h.deps, h.group().id, { via: "paystack", reference: "ref_guard", amountKobo: PRICE });
  assert.equal(h.group().payment_status, "successful");
  assert.equal(h.group().recovered_reference, "ref_guard");
});

await test("regression B3: previous purchases and enrollments cannot falsely mark a new checkout as paid", async () => {
  // Enrollment branch of isAlreadyPaid.
  const h = harness({ verify: () => ok("failed") });
  h.deps.isAlreadyPaid = async () => ({ matched: "enrollment" });
  await h.start("ref_owned_enrol");
  h.advance(10 * MIN);
  await h.cycle(); // Paystack verifies this attempt as failed
  h.advance(61 * MIN);
  const r = await h.cycle(); // due: closes already-owned instead of emailing
  const g = h.group();
  assert.equal(g.payment_status, "failed", "the group's own verified failure stands");
  assert.equal(g.is_open, false);
  assert.equal(h.calls.emails.length, 0, "no recovery email to a customer who already owns the course");
  const close = h.db.t("payment_recovery_events").find((e) => e.kind === "closed_already_owned");
  assert.ok(close);
  assert.equal(close.detail.matched, "enrollment");
  assert.equal(r.messages.closedAlreadyOwned, 1);
  assert.equal(r.messages.closedPaid, 0);

  // The retry-link call site: same already-owned close, already-paid response.
  const h2 = harness({ verify: () => ok("failed") });
  await h2.start("ref_owned_retry");
  h2.advance(10 * MIN);
  await h2.cycle();
  h2.paid.add(`ada@example.com:${COURSE}`);
  const retry = await engine.createRetryCheckout(h2.db, h2.deps, h2.group().retry_token);
  assert.equal(retry.kind, "already_paid");
  assert.equal(h2.group().payment_status, "failed");
  assert.equal(h2.group().is_open, false);
  assert.ok(h2.db.t("payment_recovery_events").some((e) => e.kind === "closed_already_owned"));
  assert.ok(!h2.db.t("payment_recovery_events").some((e) => e.kind === "paid" || e.kind === "recovered"));

  // The admin manual-send call site: same already-owned close, no email sent.
  const h3 = harness({ verify: () => ok("failed") });
  await h3.start("ref_owned_manual");
  h3.advance(10 * MIN);
  await h3.cycle();
  h3.paid.add(`ada@example.com:${COURSE}`);
  const manual = await engine.sendManualRecoveryEmail(h3.db, h3.deps, h3.group().id, "admin_1");
  assert.equal(manual.ok, false);
  assert.equal(h3.group().payment_status, "failed");
  assert.equal(h3.group().is_open, false);
  assert.equal(h3.calls.emails.length, 0);
  assert.ok(h3.db.t("payment_recovery_events").some((e) => e.kind === "closed_already_owned"));
  assert.ok(!h3.db.t("payment_recovery_events").some((e) => e.kind === "paid" || e.kind === "recovered"));
});

await test("regression B4: genuine successful payment correctly stops recovery", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_genuine");
  await failThenEmail(h);
  assert.equal(h.calls.emails.length, 1);
  await engine.markPaidByReference(h.db, h.deps, "ref_genuine");
  const g = h.group();
  assert.equal(g.payment_status, "successful");
  assert.equal(g.recovery_status, "recovered");
  assert.equal(g.recovered_reference, "ref_genuine", "the verified reference is recorded");
  assert.equal(g.next_message_at, null, "sequence cancelled");
  const ev = h.db.t("payment_recovery_events").find((e) => e.kind === "recovered");
  assert.ok(ev, "recovered event written");
  assert.equal(ev.detail.via, "paystack");
  assert.equal(ev.detail.reference, "ref_genuine", "the paid outcome carries its Paystack reference");
  h.advance(5 * 24 * HOUR);
  await h.cycle();
  assert.equal(h.calls.emails.length, 1, "no further messages after payment");
});

await test("regression B5: duplicate webhook events cannot create false or duplicate payment records", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_whdup");
  await failThenEmail(h);
  // Paystack retries webhooks: the same charge.success arrives twice.
  await engine.markPaidByReference(h.db, h.deps, "ref_whdup");
  await engine.markPaidByReference(h.db, h.deps, "ref_whdup");
  const closes = h.db.t("payment_recovery_events").filter((e) => e.kind === "paid" || e.kind === "recovered");
  assert.equal(closes.length, 1, "exactly one paid outcome for duplicate deliveries");
  assert.equal(closes[0].detail.reference, "ref_whdup");
  assert.equal(h.group().recovered_reference, "ref_whdup");
  const stats = computeRecoveryAnalytics(h.db.t("payment_recovery_groups"), h.db.t("payment_recovery_messages"));
  assert.equal(stats.recovered, 1, "recovery counted once");
  assert.equal(stats.revenueKobo, PRICE, "revenue counted once");
});

/* ------------------------------------------------------------------------ */
/* Go-live hardening: duplicate groups, Resend dedup, analytics partition    */
/* ------------------------------------------------------------------------ */

await test("go-live C1: duplicate import creates one group — re-import of a known reference is a no-op", async () => {
  const h = harness({ verify: () => ok("failed") });
  const first = await h.start("ref_c1");
  assert.equal(first.ok, true);
  const again = await h.start("ref_c1"); // same reference, group still open
  assert.equal(again.ok, true);
  assert.equal(again.reason, "already_tracked");
  assert.equal(again.groupId, first.groupId);
  assert.equal(h.db.t("payment_recovery_groups").length, 1, "still one group");
  assert.equal(h.db.t("payment_recovery_attempts").length, 1, "still one attempt row");
  assert.equal(
    h.db.t("payment_recovery_events").filter((e) => e.kind === "attempt_created").length,
    1,
    "no phantom attempt_created event for the duplicate import",
  );
  // After the group closes, a re-import must NOT create a zombie group.
  h.paid.add(`ada@example.com:${COURSE}`);
  h.advance(10 * MIN);
  await h.cycle(); // attempt verifies failed, recovery scheduled
  h.advance(61 * MIN);
  await h.cycle(); // due pass closes already-owned
  assert.equal(h.group().is_open, false);
  const reimport = await h.start("ref_c1");
  assert.equal(reimport.reason, "already_tracked");
  assert.equal(h.db.t("payment_recovery_groups").length, 1, "no second group for a closed checkout");
  assert.equal(h.db.t("payment_recovery_attempts").length, 1);
});

await test("go-live C2: repeated page-pull + verification cycles create no new group and no event spam", async () => {
  const { registerPulledRows } = await import(ts("lib/payment-recovery/page-pull-core.ts"));
  const h = harness({ verify: () => ok("abandoned") });
  const row = {
    reference: "T_CYCLE", status: "abandoned", amount: PRICE, currency: "NGN",
    customer: { email: "cycle@example.com", first_name: "Cy", last_name: "Cle" },
    metadata: {}, page: { slug: "ai-ads-masterclass", name: "AI Ads Automation Masterclass" },
    created_at: new Date(h.now() - 45 * MIN).toISOString(),
  };
  for (let i = 0; i < 5; i++) {
    const s = await registerPulledRows(h.db, h.deps, [row]); // scheduler pull every cycle
    if (i > 0) assert.equal(s.registered, 0, "repeat pulls register nothing new");
    await h.cycle();
    h.advance(5 * MIN);
  }
  assert.equal(h.db.t("payment_recovery_groups").length, 1, "one group after five pulls");
  assert.equal(h.db.t("payment_recovery_attempts").length, 1, "one attempt row after five pulls");
  assert.equal(
    h.db.t("payment_recovery_events").filter((e) => e.kind === "attempt_created").length,
    1,
    "exactly one attempt_created event after five pulls",
  );
});

await test("go-live C3: duplicate open groups cannot both send — surplus closes as auditable duplicate", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_c3");
  const keeper = h.group();
  // A legacy-representation duplicate of the same checkout identity (same
  // email + course_id, different product_id form), open and empty — the shape
  // the pre-fix import produced. Inserted directly, as production data exists.
  const zombieInsert = await h.db.from("payment_recovery_groups").insert({
    customer_email: "ada@example.com", customer_name: "Ada Obi", student_id: null,
    course_id: COURSE, product_type: "legacy", product_id: `legacy:dup`,
    product_context: {}, product_title: "AI Ads Automation Masterclass",
    amount_kobo: PRICE, currency: "NGN", payment_status: "failed", recovery_status: "scheduled",
    is_open: true, source: "checkout", bank_reference: "DSX-REC-DUP001", retry_token: "d".repeat(48),
    first_attempt_at: new Date(h.now()).toISOString(), failed_at: new Date(h.now()).toISOString(),
    next_message_at: new Date(h.now()).toISOString(),
  }).select("*").maybeSingle();
  assert.equal(zombieInsert.error, null);
  const zombie = h.db.t("payment_recovery_groups").find((g) => g.bank_reference === "DSX-REC-DUP001");
  assert.ok(zombie && zombie.id !== keeper.id);

  h.advance(10 * MIN);
  const r = await h.cycle(); // dedupe runs first, then verify + due pass
  assert.equal(r.dedupe.closedDuplicates, 1, "the surplus group was closed by dedupe");
  const after = h.db.t("payment_recovery_groups").find((g) => g.id === zombie.id);
  assert.equal(after.is_open, false);
  assert.equal(after.recovery_status, "cancelled");
  assert.equal(after.payment_status, "failed", "duplicate close never touches the verified payment status");
  const dupEvent = h.db.t("payment_recovery_events").find((e) => e.group_id === zombie.id && e.kind === "closed_duplicate");
  assert.ok(dupEvent, "auditable closed_duplicate event written");
  assert.equal(dupEvent.detail.duplicate_of, keeper.id);
  assert.ok(!h.db.t("payment_recovery_events").some((e) => e.group_id === zombie.id && (e.kind === "paid" || e.kind === "recovered")), "no paid event on the duplicate");
  h.advance(61 * MIN);
  await h.cycle();
  assert.equal(h.calls.emails.length, 1, "exactly one sequence sends — the keeper's");
  assert.equal(h.calls.emails[0].to, "ada@example.com");
});

await test("go-live C4: zombie group with no attempts closes as duplicate of the closed attempt owner (DSX-REC-B722EF shape)", async () => {
  const h = harness({ verify: () => ok("abandoned") });
  // Original group: imports the checkout, verifies abandoned, closes already-owned.
  const created = await engine.registerCheckoutAttempt(h.db, h.deps, {
    reference: "T_ZOMBIE_SRC", email: "zombie@example.com", fullName: "Zed Zombie",
    courseId: COURSE, productType: "course", productId: COURSE,
    productTitle: "AI Ads Automation Masterclass", amountKobo: PRICE,
    source: "payment_page", verifyImmediately: true,
    attemptCreatedAt: new Date(h.now() - 75 * MIN).toISOString(),
  });
  assert.equal(created.ok, true);
  h.paid.add(`zombie@example.com:${COURSE}`);
  await h.cycle();
  const owner = h.group();
  assert.equal(owner.is_open, false);
  assert.ok(h.db.t("payment_recovery_events").some((e) => e.kind === "closed_already_owned"));
  // The zombie: an open group for the same identity with NO attempt rows,
  // exactly what production group DSX-REC-B722EF looks like.
  const zInsert = await h.db.from("payment_recovery_groups").insert({
    customer_email: "zombie@example.com", customer_name: "Zed Zombie", student_id: null,
    course_id: COURSE, product_type: "course", product_id: COURSE,
    product_context: {}, product_title: "AI Ads Automation Masterclass",
    amount_kobo: PRICE, currency: "NGN", payment_status: "awaiting_payment", recovery_status: "none",
    is_open: true, source: "payment_page", bank_reference: "DSX-REC-ZOMB01", retry_token: "e".repeat(48),
    first_attempt_at: new Date(h.now()).toISOString(),
  }).select("*").maybeSingle();
  assert.equal(zInsert.error, null, "zombie insert succeeds because the owner group is closed");
  const zombie = h.db.t("payment_recovery_groups").find((g) => g.bank_reference === "DSX-REC-ZOMB01");
  const r = await h.cycle();
  assert.equal(r.dedupe.closedDuplicates, 1);
  const after = h.db.t("payment_recovery_groups").find((g) => g.id === zombie.id);
  assert.equal(after.is_open, false, "zombie is closed, never message-eligible");
  assert.equal(after.payment_status, "awaiting_payment", "status untouched — no manufactured outcome");
  const dupEvent = h.db.t("payment_recovery_events").find((e) => e.group_id === zombie.id && e.kind === "closed_duplicate");
  assert.ok(dupEvent);
  assert.equal(dupEvent.detail.duplicate_of, owner.id, "attributed to the group that owns the attempts");
  assert.equal(h.calls.emails.length, 0, "no email from either group");
  assert.ok(!h.db.t("payment_recovery_events").some((e) => e.group_id === zombie.id && (e.kind === "paid" || e.kind === "recovered")));
});

await test("go-live C5: duplicate Resend delivery webhook is idempotent", async () => {
  const h = harness({ verify: () => ok("failed") });
  await h.start("ref_resend_dup");
  await failThenEmail(h);
  const msg = h.db.t("payment_recovery_messages")[0];
  const evt = { type: "email.delivered", created_at: new Date(h.now()).toISOString(), data: { email_id: msg.resend_id } };
  const r1 = await engine.handleResendEvent(h.db, h.deps, evt);
  const r2 = await engine.handleResendEvent(h.db, h.deps, evt); // Resend retries the same delivery
  assert.ok(r1.handled && r2.handled);
  assert.equal(h.db.t("payment_recovery_messages").length, 1, "still one message row");
  assert.equal(h.db.t("payment_recovery_messages")[0].status, "delivered", "status applied once, stable on redelivery");
  assert.equal(h.group().last_email_status, "delivered");
  assert.equal(h.calls.emails.length, 1, "a delivery webhook never triggers a resend");
  // The route additionally dedupes by svix-id before the engine is reached.
  const route = src("app/api/webhooks/resend/route.ts");
  assert.match(route, /payment_recovery_webhook_events/);
  assert.match(route, /duplicate: true/);
});

await test("go-live C6: analytics payment states partition the order total; already-owned is never recovered", async () => {
  const g = (over) => ({
    course_id: COURSE, product_title: "AI Ads Automation Masterclass",
    payment_status: "awaiting_payment", recovery_status: "none",
    failed_at: null, abandoned_at: null, emails_sent: 0,
    recovered_via: null, recovered_amount_kobo: null, recovered_after_step: null, ...over,
  });
  const groups = [
    g({ payment_status: "successful", recovery_status: "recovered", emails_sent: 2, recovered_via: "paystack", recovered_amount_kobo: PRICE, recovered_after_step: "initial" }),
    g({ payment_status: "bank_transfer_confirmed", recovery_status: "recovered", emails_sent: 1, recovered_via: "bank_transfer", recovered_amount_kobo: PRICE }),
    g({ payment_status: "failed", failed_at: "2026-11-28T10:00:00Z" }),
    // The production overlap shape: abandoned once, then a new attempt flipped
    // the current status back to awaiting_payment while abandoned_at persisted.
    g({ payment_status: "awaiting_payment", abandoned_at: "2026-11-28T09:00:00Z" }),
    g({ payment_status: "abandoned", abandoned_at: "2026-11-28T09:30:00Z" }),
    // Already-owned close: verified status abandoned, recovery cancelled.
    g({ payment_status: "abandoned", recovery_status: "cancelled", abandoned_at: "2026-11-28T09:45:00Z" }),
    g({ payment_status: "bank_transfer_pending", abandoned_at: "2026-11-28T08:00:00Z" }),
    g({ payment_status: "reversed" }),
    g({ payment_status: "expired", abandoned_at: "2026-11-20T08:00:00Z" }),
    g({ payment_status: "pending" }),
  ];
  const stats = computeRecoveryAnalytics(groups, [
    { status: "delivered" }, { status: "sent" }, { status: "bounced" },
  ]);
  assert.equal(stats.started, 10);
  assert.equal(
    stats.successful + stats.failed + stats.abandoned + stats.pending + stats.bankPending + stats.other,
    stats.started,
    "payment-state buckets partition the total (no double counting)",
  );
  assert.equal(stats.successful, 2);
  assert.equal(stats.abandoned, 2, "current-status abandoned only — the awaiting_payment group is not double counted");
  assert.equal(stats.pending, 2);
  assert.equal(stats.other, 2, "reversed + expired");
  assert.equal(stats.everAbandoned, 5, "ever-abandoned remains available as its own metric");
  assert.equal(stats.eligible, 6, "ever failed or abandoned");
  assert.equal(stats.recovered, 2, "already-owned close is not a recovery");
  assert.equal(stats.revenueKobo, 2 * PRICE, "revenue only from verified recovered orders — never from abandoned or already-owned groups");
  assert.equal(stats.bankRevenueKobo, PRICE, "the bank-transfer share of recovered revenue is also broken out");
  assert.equal(stats.emailsSent, 3, "sent counts messages that left, incl. later states");
  assert.equal(stats.emailsDelivered, 1, "delivered counts provider-confirmed only — sent is not delivered");
  assert.equal(stats.emailsBounced, 1);
});

await test("go-live C7: retry link never dead-ends when the catalog cannot resolve the product", async () => {
  // Product row missing entirely (loadProduct -> null): the buyer is sent to
  // the product page to pay, not to the "unavailable" error page, and no
  // Paystack transaction is created from the stored order row.
  const h = harness({ verify: () => ok("abandoned") });
  h.deps.loadProduct = async () => null;
  await h.start("ref_fb_null");
  const r = await engine.createRetryCheckout(h.db, h.deps, h.group().retry_token);
  assert.equal(r.kind, "redirect");
  assert.equal(r.url, `https://www.digitalskillx.com/course/${COURSE}`);
  assert.equal(h.calls.init.length, 0, "no Paystack init on the fallback path");
  assert.equal(h.calls.pendingTx.length, 0, "no pending transaction on the fallback path");
  const kinds = h.db.t("payment_recovery_events").map((e) => e.kind);
  assert.ok(kinds.includes("retry_product_fallback"), "fallback leaves an audit event");

  // Product present but not purchasable through the native catalog
  // (available=false — e.g. enrollment flags differ): same graceful fallback.
  const h2 = harness({ verify: () => ok("abandoned"), product: { title: "AI Ads Automation Masterclass", priceKobo: PRICE, available: false } });
  await h2.start("ref_fb_unavail");
  const r2 = await engine.createRetryCheckout(h2.db, h2.deps, h2.group().retry_token);
  assert.equal(r2.kind, "redirect");
  assert.equal(r2.url, `https://www.digitalskillx.com/course/${COURSE}`);
  assert.equal(h2.calls.init.length, 0);

  // No course link at all (legacy-shaped group): nothing to fall back to, so
  // the original unavailable error is preserved.
  const h3 = harness({ verify: () => ok("abandoned") });
  h3.deps.loadProduct = async () => null;
  await h3.start("ref_fb_legacy");
  h3.db.t("payment_recovery_groups")[0].course_id = null;
  const r3 = await engine.createRetryCheckout(h3.db, h3.deps, h3.group().retry_token);
  assert.equal(r3.kind, "error");
  assert.equal(r3.code, "unavailable");

  // Server-side resolver treats legacy groups like course groups (static:
  // server.ts needs the live DB, so assert the branch exists alongside the
  // fulfilBankTransfer legacy handling).
  assert.match(src("lib/payment-recovery/server.ts"), /group\.product_type === "course" \|\| group\.product_type === "legacy"/);
});

await test("test addresses are excluded: no group, no email, in-flight test groups close auditable", async () => {
  const h = harness({ verify: () => ok("failed") });
  // Group creation refuses the excluded address outright.
  const refused = await h.start("ref_admin_test", "admin@digitalskillx.com");
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "excluded_test_address");
  assert.equal(h.db.t("payment_recovery_groups").length, 0, "no group for a test address");

  // A test group created before the exclusion existed (inserted directly,
  // the production shape) is closed by the scheduler without any email.
  const seeded = await h.db.from("payment_recovery_groups").insert({
    customer_email: "admin@digitalskillx.com", customer_name: "Admin Test", student_id: null,
    course_id: COURSE, product_type: "course", product_id: COURSE,
    product_context: {}, product_title: "AI Ads Automation Masterclass",
    amount_kobo: PRICE, currency: "NGN", payment_status: "failed", recovery_status: "in_progress",
    is_open: true, source: "payment_page", bank_reference: "DSX-REC-TEST01", retry_token: "f".repeat(48),
    first_attempt_at: new Date(h.now()).toISOString(), failed_at: new Date(h.now()).toISOString(),
    initial_sent_at: new Date(h.now()).toISOString(), last_email_step: "initial", emails_sent: 1,
    next_message_at: new Date(h.now()).toISOString(),
  }).select("*").maybeSingle();
  assert.equal(seeded.error, null);
  const r = await h.cycle();
  assert.equal(r.messages.closedTestAddress, 1, "scheduler closes the in-flight test group");
  const g = h.db.t("payment_recovery_groups")[0];
  assert.equal(g.is_open, false);
  assert.equal(g.recovery_status, "cancelled");
  assert.equal(g.payment_status, "failed", "verified payment status untouched");
  assert.equal(h.calls.emails.length, 0, "no email to the test address");
  assert.ok(h.db.t("payment_recovery_events").some((e) => e.kind === "closed_test_address"), "auditable close event");

  // Manual send to a test group is refused the same way.
  const h2 = harness({ verify: () => ok("failed") });
  await h2.db.from("payment_recovery_groups").insert({
    customer_email: "Admin@DigitalSkillX.com", customer_name: "Admin Test", student_id: null,
    course_id: COURSE, product_type: "course", product_id: COURSE,
    product_context: {}, product_title: "AI Ads Automation Masterclass",
    amount_kobo: PRICE, currency: "NGN", payment_status: "abandoned", recovery_status: "scheduled",
    is_open: true, source: "checkout", bank_reference: "DSX-REC-TEST02", retry_token: "a".repeat(48),
    first_attempt_at: new Date(h2.now()).toISOString(), abandoned_at: new Date(h2.now()).toISOString(),
    next_message_at: new Date(h2.now()).toISOString(),
  }).select("*").maybeSingle();
  const manual = await engine.sendManualRecoveryEmail(h2.db, h2.deps, h2.db.t("payment_recovery_groups")[0].id, "admin_1");
  assert.equal(manual.ok, false);
  assert.equal(h2.calls.emails.length, 0, "manual send to a test address sends nothing");
  assert.equal(h2.db.t("payment_recovery_groups")[0].is_open, false, "manual path closes the test group");
});

await test("admin test-send: Email 1 to the owner only, /ai-ad/ recovery1 link + tokenised opt-out from a dedicated test group", async () => {
  const h = harness({ verify: () => ok("failed") });
  const r = await engine.sendRecoveryTestEmail(h.db, h.deps);
  assert.equal(r.ok, true);
  assert.equal(h.calls.emails.length, 1);
  const e = h.calls.emails[0];
  assert.equal(e.to, "bamzonline01@gmail.com", "test send goes to the owner's address only");
  assert.equal(e.subject, "Bamidele, did something go wrong?");
  assert.match(e.html, /Hi Bamidele,/);
  // The payment link is the /ai-ad/ recovery1 link — the same link a
  // course Email 1 carries. The opt-out stays the real
  // tokenised URL for the test group.
  assert.match(e.html, /Here&#39;s your payment link:/, "exact Email 1 copy line before the link");
  assert.match(e.html, /Finish your payment here: <a href="https:\/\/aimoneycode\.com\.ng\/ai-ad\/\?utm_source=email&amp;utm_medium=recovery&amp;utm_content=recovery1"/, "payment link is /ai-ad/ with recovery1 UTM");
  assert.doesNotMatch(e.html, /\/api\/payment-recovery\/retry/, "no retry-route link in the test email");
  assert.doesNotMatch(e.html, /digitalskillx\.com\/course\//, "no plain course-page link anywhere in the test email");
  const optOutMatch = e.html.match(/\/api\/payment-recovery\/opt-out\?t=([0-9a-f]{48})/);
  assert.ok(optOutMatch, "opt-out link is the real tokenised opt-out URL");
  assert.match(e.html, /Questions\? Message me here/);
  assert.ok(e.tags.some((t) => t.name === "step" && t.value === "test_email1"), "tagged as a test send");
  assert.match(e.idempotencyKey, /^payment-recovery\/test-send:email1:/);
  // Double submit in the same minute sends once.
  const rSameMinute = await engine.sendRecoveryTestEmail(h.db, h.deps);
  assert.equal(rSameMinute.ok, true);
  assert.equal(h.calls.emails.length, 1, "second test submit in the same minute sends no copy");

  // Exactly one dedicated test group, marked as such, never scheduled.
  const groups = h.db.t("payment_recovery_groups");
  assert.equal(groups.length, 1, "one test group created");
  const g = groups[0];
  assert.equal(g.customer_email, "bamzonline01+recoverytest@gmail.com", "group uses the plus-alias that does not own the course");
  assert.equal(g.retry_token, optOutMatch[1], "opt-out token is the group's retry token");
  assert.equal(g.product_id, COURSE);
  assert.equal(g.course_id, COURSE);
  assert.equal(g.amount_kobo, PRICE);
  assert.equal(g.payment_status, "awaiting_payment");
  assert.equal(g.recovery_status, "none", "test group is never in a schedulable state");
  assert.equal(g.next_message_at, null, "test group has no scheduled send");
  assert.equal(g.source, "checkout", "closest valid source value (schema CHECK has no admin_test)");
  assert.equal(g.product_context.admin_test, true, "group is marked as the admin test group");
  assert.ok(h.db.t("payment_recovery_events").some((ev) => ev.kind === "admin_test_group_created"), "creation is auditable");
  assert.equal(h.db.t("payment_recovery_messages").length, 0, "no message rows for the test group");

  // The test group's retry link behaves like a real abandoner's: the
  // plus-alias does not own the course, so checkout reaches Paystack.
  const retry = await engine.createRetryCheckout(h.db, h.deps, g.retry_token);
  assert.equal(retry.kind, "redirect", "test retry link reaches Paystack, no login wall");
  assert.match(retry.url, /^https:\/\/checkout\.paystack\.com\//);

  // A second test send reuses the same group — no duplicates.
  h.advance(2 * MIN);
  const rDup = await engine.sendRecoveryTestEmail(h.db, h.deps);
  assert.equal(rDup.ok, true);
  assert.equal(h.db.t("payment_recovery_groups").length, 1, "test group is reused, not duplicated");
  assert.equal(h.db.t("payment_recovery_groups")[0].retry_token, g.retry_token, "same token across test sends");

  // Scheduler cycles never email the sequence to the test group — not even
  // after the retry attempt created above resolves as failed (afterTerminal
  // never schedules this group).
  const before = h.calls.emails.length;
  for (let i = 0; i < 3; i++) {
    h.advance(24 * HOUR);
    await h.cycle();
  }
  assert.equal(h.calls.emails.length, before, "scheduler never sends to the test group");
  assert.equal(h.db.t("payment_recovery_messages").filter((m) => m.group_id === g.id).length, 0, "still no message rows for the test group");
  const after = h.db.t("payment_recovery_groups")[0];
  assert.equal(after.recovery_status, "none", "a failed test retry never schedules the sequence");
  assert.equal(after.next_message_at, null, "test group never gets a scheduled send time");
});

await test("carryover: partway groups continue into the 30-email sequence, nobody twice, never 2 same day", async () => {
  // Group that finished the old 14 (last step reminder_264h), resumed by
  // migration 0067 to in_progress: next email is Email 15, then Email 16
  // waits until 09:00 Lagos the next day.
  const h = harness({ verify: () => ok("failed"), startAt: "2026-12-21T10:00:00Z" });
  await h.start("ref_carry");
  await failThenEmail(h);
  const g = h.group();
  Object.assign(g, { last_email_step: "reminder_264h", emails_sent: 14, recovery_status: "in_progress", next_message_at: new Date(h.now()).toISOString(), initial_sent_at: new Date(h.now() - 14 * 24 * HOUR).toISOString(), last_email_at: new Date(h.now() - 24 * HOUR).toISOString() });
  const before = h.calls.emails.length;
  await h.cycle();
  assert.equal(h.calls.emails.length, before + 1, "Email 15 sent on carryover");
  assert.equal(h.calls.emails.at(-1).subject, "what ₦540,000 of value looks like");
  assert.ok(h.calls.emails.at(-1).html.includes("utm_content=recovery15"), "recovery15 link");
  const nextAt = Date.parse(g.next_message_at);
  assert.equal(lagosHour(nextAt), 9, "Email 16 at 09:00 Lagos");
  assert.ok(nextAt - h.now() >= 12 * HOUR, "Email 16 not the same Lagos day");
  // Pre-cutoff group stopped at Email 4 under the old guard now continues.
  const h2 = harness({ verify: () => ok("failed"), startAt: "2026-12-21T10:00:00Z" });
  await h2.start("ref_carry2");
  await failThenEmail(h2);
  Object.assign(h2.group(), { last_email_step: "reminder_24h", emails_sent: 4, recovery_status: "in_progress", next_message_at: new Date(h2.now()).toISOString(), initial_sent_at: "2026-12-10T10:00:00Z", last_email_at: new Date(h2.now() - 24 * HOUR).toISOString() });
  await h2.cycle();
  assert.equal(h2.calls.emails.at(-1).subject, "why boosting keeps failing you", "Email 5 after carryover");
  const mig = src("db/migrations/0067_recovery_thirty_email_sequence.sql");
  assert.match(mig, /reminder_648h/, "migration allows Email 30 step");
  assert.match(mig, /recovery_status = 'in_progress'/, "migration resumes completed groups");
});

await test("render smoke: manual renders Email 1, legacy finals render the final letter, previews returned", async () => {
  const { renderRecoveryEmail } = await import(ts("lib/payment-recovery/templates.ts"));
  const base = {
    firstName: "Ada", productTitle: "AI Ads Automation Masterclass", amountKobo: PRICE,
    bankReference: "DSX-REC-SMOKE", paymentUrl: "https://aimoneycode.com.ng/complete-your-payment/",
    optOutUrl: "https://www.digitalskillx.com/api/payment-recovery/opt-out?t=abc", reason: "abandoned",
  };
  const manual = renderRecoveryEmail({ ...base, step: "manual" });
  assert.equal(manual.subject, "Ada, did something go wrong?");
  assert.equal(manual.preview, "Your payment didn't go through. Here's how to finish in a minute.");
  // Payment section at the CTA: one paragraph linking to the WP page.
  assert.match(manual.html, /Finish your payment here: <a href="https:\/\/aimoneycode\.com\.ng\/complete-your-payment\/"[^>]*>complete your payment here<\/a>\. You can pay online by card, bank transfer, OPay or USSD, or send a direct transfer to my OPay and WhatsApp me your receipt\./, "payment section carries the WP payment URL and the full sentence");
  assert.doesNotMatch(manual.html, /\/api\/payment-recovery\/retry/, "no retry-route link in rendered emails");
  assert.match(manual.html, /opt-out\?t=abc/, "opt-out URL still carries the group token");
  assert.doesNotMatch(manual.html, /Prefer a direct transfer/, "footer transfer line stays removed");
  assert.ok(
    manual.html.indexOf("Stop payment reminders for this order") > manual.html.indexOf("Finish your payment here"),
    "opt-out stays last, after the payment section",
  );
  const legacy = renderRecoveryEmail({ ...base, step: "final_120h" });
  assert.equal(legacy.subject, "Should I close your file?");
  const noName = renderRecoveryEmail({ ...base, step: "initial", firstName: null });
  assert.match(noName.html, /Hi there,/);
});

console.log(`\n${passed} payment recovery tests passed`);
if (process.exitCode) process.exit(process.exitCode);
