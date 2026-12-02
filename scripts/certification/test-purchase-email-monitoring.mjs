#!/usr/bin/env node
/**
 * Purchase email delivery monitoring — offline regression suite.
 *
 * Guards the 2026-12-01 incident: purchase emails recorded only Resend
 * ACCEPTANCE, message ids were discarded, and no delivery/bounce/suppression
 * outcome was ever stored — a suppressed buyer lost the only copy of their
 * account password invisibly. Runs the real engine
 * (lib/purchase-email/engine.ts) against an in-memory query fake with the
 * production uniqueness rules. No live sends, no real students.
 *
 * Run: npm run test:purchase-email-monitoring
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ts = (rel) => pathToFileURL(join(root, rel)).href;
const src = (rel) => readFileSync(join(root, rel), "utf8");

const engine = await import(ts("lib/purchase-email/engine.ts"));
const {
  ensurePurchaseEmailRecord,
  sendPurchaseEmailTracked,
  applyResendDeliveryEvent,
  processDueRetries,
  resolveStaleDeliveries,
  reconcilePurchaseEmails,
  runPurchaseEmailMonitor,
  resendPurchaseAccessEmail,
  recoverPurchaseAccessWithNewEmail,
  retryBackoffMs,
  MAX_SEND_ATTEMPTS,
} = engine;

const COURSE = "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb";
const STUDENT = "11111111-2222-3333-4444-555555555555";
const PRICE = 1_499_900;
const MIN = 60_000;
const HOUR = 60 * MIN;

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`PASS: ${label}`);
}

/* ------------------------------------------------------------------------ */
/* In-memory Supabase fake (same shape as test-payment-recovery.mjs)          */
/* ------------------------------------------------------------------------ */
const UNIQUE = {
  purchase_email_deliveries: [
    (r) => `ref_type:${r.transaction_reference}:${r.email_type}`,
    (r) => (r.provider_message_id ? `mid:${r.provider_message_id}` : null),
  ],
  purchase_email_attempts: [(r) => `att:${r.delivery_id}:${r.attempt_no}`],
  transactions: [(r) => `ref:${r.reference}`],
  enrollments: [(r) => `enr:${r.student_id}:${r.course_id}`],
};
const DEFAULTS = {
  purchase_email_deliveries: {
    status: "pending",
    provider_message_id: null,
    attempt_count: 0,
    last_error: null,
    last_attempt_at: null,
    next_retry_at: null,
    delivered_at: null,
    flagged_for_intervention: false,
    recovered_to: null,
    recovered_at: null,
    course_id: null,
    student_id: null,
  },
  transactions: { student_id: null, course_id: null, paystack_data: null, receipt_email_sent_at: null },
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
    const st = { op: "select", filters: [], payload: null, want: false, order: null, orderAsc: true, max: null };
    const match = (row) =>
      st.filters.every(({ type, col, val }) => {
        const v = pick(row, col);
        if (type === "eq") return v === val;
        if (type === "ilike") return v !== null && v !== undefined && String(v).toLowerCase() === String(val).toLowerCase();
        if (type === "is") return v === val;
        if (type === "not_is") return v !== val;
        if (type === "in") return val.includes(v);
        if (type === "lt") return v !== null && v !== undefined && String(v) < String(val);
        if (type === "lte") return v !== null && v !== undefined && String(v) <= String(val);
        if (type === "gt") return v !== null && v !== undefined && String(v) > String(val);
        if (type === "gte") return v !== null && v !== undefined && String(v) >= String(val);
        return true;
      });
    async function exec() {
      await new Promise((r) => setImmediate(r));
      const rows = t(table);
      if (st.op === "insert") {
        const row = { ...(DEFAULTS[table] ?? {}), ...st.payload };
        row.id ??= `${table.slice(0, 4)}_${++seq}`;
        row.created_at ??= new Date(clock.now).toISOString();
        row.updated_at ??= row.created_at;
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
      if (st.order) {
        hit.sort((a, b) => String(a[st.order] ?? "").localeCompare(String(b[st.order] ?? "")));
        if (!st.orderAsc) hit.reverse();
      }
      if (st.max != null) hit = hit.slice(0, st.max);
      return { data: hit, error: null };
    }
    const api = {
      insert(p) { st.op = "insert"; st.payload = p; return api; },
      update(p) { st.op = "update"; st.payload = p; return api; },
      delete() { st.op = "delete"; return api; },
      select() { st.want = true; return api; },
      eq(col, val) { st.filters.push({ type: "eq", col, val }); return api; },
      ilike(col, val) { st.filters.push({ type: "ilike", col, val }); return api; },
      is(col, val) { st.filters.push({ type: "is", col, val }); return api; },
      not(col, op, val) { st.filters.push({ type: "not_is", col, val }); return api; },
      in(col, val) { st.filters.push({ type: "in", col, val }); return api; },
      lt(col, val) { st.filters.push({ type: "lt", col, val }); return api; },
      lte(col, val) { st.filters.push({ type: "lte", col, val }); return api; },
      gt(col, val) { st.filters.push({ type: "gt", col, val }); return api; },
      gte(col, val) { st.filters.push({ type: "gte", col, val }); return api; },
      order(col, opts) { st.order = col; st.orderAsc = opts?.ascending !== false; return api; },
      limit(n) { st.max = n; return api; },
      async maybeSingle() {
        const r = await exec();
        return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error };
      },
      async single() {
        const r = await exec();
        const row = Array.isArray(r.data) ? r.data[0] ?? null : r.data;
        return row ? { data: row, error: null } : { data: null, error: { message: "not found" } };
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
function harness(overrides = {}) {
  const clock = { now: Date.parse("2026-12-01T10:00:00Z") };
  const db = createDb(clock);
  const calls = { sends: [], sleeps: [], audits: [], repairs: [], held: [], verifies: [], statusReads: [] };
  let msgSeq = 0;
  const deps = {
    now: () => clock.now,
    sendEmail: overrides.sendEmail ?? (async (p) => {
      calls.sends.push(p);
      return { messageId: `re_msg_${++msgSeq}` };
    }),
    renderAccessEmail: overrides.renderAccessEmail ?? (async (tx) => ({
      to: "buyer@example.com",
      subject: "Your course access is ready",
      html: `<p>access ${tx.reference}</p>`,
    })),
    renderReceiptEmail: overrides.renderReceiptEmail ?? (async (tx) => ({
      to: "buyer@example.com",
      subject: "Payment receipt",
      html: `<p>receipt ${tx.reference}</p>`,
    })),
    verifyPaystack: overrides.verifyPaystack ?? (async (reference) => {
      calls.verifies.push(reference);
      return { status: "success", amount: PRICE, currency: "NGN" };
    }),
    repairEnrolment: overrides.repairEnrolment ?? (async (tx) => {
      calls.repairs.push(tx.reference);
      await db.from("enrollments").insert({ student_id: tx.student_id, course_id: tx.course_id, source: "purchase" });
      return { ok: true };
    }),
    refulfilHeld: overrides.refulfilHeld ?? (async (tx) => {
      calls.held.push(tx.reference);
      return { ok: false, error: "still_held" };
    }),
    getResendEmailStatus: overrides.getResendEmailStatus ?? (async (id) => {
      calls.statusReads.push(id);
      return null;
    }),
    sleep: async (ms) => { calls.sleeps.push(ms); },
    audit: async (entry) => { calls.audits.push(entry); },
  };
  if (overrides.sendEmail) {
    const orig = deps.sendEmail;
    deps.sendEmail = async (p) => { calls.sends.push(p); return orig(p); };
  }
  const advance = (ms) => { clock.now += ms; };
  return { clock, db, deps, calls, advance };
}

async function seedTx(db, clock, reference, over = {}) {
  await db.from("transactions").insert({
    reference,
    status: "success",
    amount: PRICE,
    currency: "NGN",
    student_id: STUDENT,
    course_id: COURSE,
    paystack_data: { source: "paystack_payment_page", product_key: "ai-ads-automation-masterclass" },
    receipt_email_sent_at: null,
    created_at: new Date(clock.now).toISOString(),
    ...over,
  });
}
async function seedProfile(db) {
  await db.from("profiles").insert({ id: STUDENT, email: "buyer@example.com", full_name: "Ada Buyer" });
}
async function seedEnrolment(db) {
  await db.from("enrollments").insert({ student_id: STUDENT, course_id: COURSE, source: "purchase" });
}
const deliveries = (db) => db.t("purchase_email_deliveries");
const attempts = (db) => db.t("purchase_email_attempts");
const rendered = { to: "buyer@example.com", subject: "Your course access is ready", html: "<p>access</p>" };

/* ------------------------------------------------------------------------ */
/* 1. Successful purchase + successful email delivery                        */
/* ------------------------------------------------------------------------ */
{
  const h = harness();
  await seedTx(h.db, h.clock, "ref_1");
  await seedEnrolment(h.db);
  const r = await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_1",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  assert.equal(r.sent, true);
  assert.equal(deliveries(h.db).length, 1);
  assert.equal(deliveries(h.db)[0].status, "accepted", "acceptance must not be recorded as delivery");
  assert.equal(deliveries(h.db)[0].provider_message_id, "re_msg_1");
  assert.equal(attempts(h.db).length, 1);
  assert.equal(attempts(h.db)[0].outcome, "accepted");

  const evt = { type: "email.delivered", created_at: new Date(h.clock.now).toISOString(), data: { email_id: "re_msg_1" } };
  const applied = await applyResendDeliveryEvent(h.db, h.deps, evt);
  assert.equal(applied.handled, true);
  assert.equal(deliveries(h.db)[0].status, "delivered");
  assert.ok(deliveries(h.db)[0].delivered_at);
  // Duplicate webhook event is idempotent.
  await applyResendDeliveryEvent(h.db, h.deps, evt);
  assert.equal(deliveries(h.db)[0].status, "delivered");
  assert.equal(deliveries(h.db).length, 1);
  ok("1. purchase + email delivered (acceptance tracked separately, duplicate event idempotent)");
}

/* ------------------------------------------------------------------------ */
/* 2. Initial submission failure -> automatic retry succeeds                 */
/* ------------------------------------------------------------------------ */
{
  let failures = 1;
  const h = harness({
    sendEmail: async () => (failures-- > 0 ? { error: "provider temporarily unavailable" } : { messageId: "re_retry_1" }),
  });
  await seedTx(h.db, h.clock, "ref_2");
  const r = await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_2",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  assert.equal(r.sent, false);
  const row = deliveries(h.db)[0];
  assert.equal(row.status, "failed");
  assert.equal(row.next_retry_at, new Date(h.clock.now + 5 * MIN).toISOString(), "first backoff is 5 minutes");
  assert.equal(attempts(h.db).length, 1);
  assert.equal(attempts(h.db)[0].outcome, "failed");

  // Not due yet: worker must not send early.
  const early = await processDueRetries(h.db, h.deps);
  assert.equal(early.sent, 0);
  h.advance(5 * MIN);
  const due = await processDueRetries(h.db, h.deps);
  assert.equal(due.sent, 1);
  assert.equal(deliveries(h.db)[0].status, "accepted");
  assert.equal(deliveries(h.db)[0].provider_message_id, "re_retry_1");
  assert.equal(deliveries(h.db)[0].attempt_count, 2);
  assert.equal(attempts(h.db).length, 2, "retry is an attempt on the same logical record");
  assert.equal(deliveries(h.db).length, 1, "no duplicate logical record");
  ok("2. submission failure -> backoff -> automatic retry succeeds on the same record");
}

/* ------------------------------------------------------------------------ */
/* 3. Rate-limit rejection -> paced backoff retry                            */
/* ------------------------------------------------------------------------ */
{
  const h = harness({
    sendEmail: async () => ({ error: "rate_limit_exceeded: Too many requests. You can only make 10 requests per second." }),
  });
  await seedTx(h.db, h.clock, "ref_3a");
  await seedTx(h.db, h.clock, "ref_3b");
  for (const ref of ["ref_3a", "ref_3b"]) {
    await sendPurchaseEmailTracked(h.db, h.deps, {
      transactionReference: ref,
      emailType: "payment_receipt",
      recipient: "buyer@example.com",
      courseId: COURSE,
      studentId: STUDENT,
      preRendered: { ...rendered, subject: "Payment receipt" },
    });
  }
  assert.ok(deliveries(h.db).every((d) => d.status === "failed"));
  assert.equal(retryBackoffMs(1), 5 * MIN);
  assert.equal(retryBackoffMs(2), 15 * MIN);
  h.advance(5 * MIN);
  const before = h.calls.sends.length;
  const res = await processDueRetries(h.db, h.deps);
  assert.equal(res.due, 2);
  assert.equal(h.calls.sends.length - before, 2);
  assert.deepEqual(h.calls.sleeps, [150], "worker paces sends ~150ms apart");
  assert.ok(
    deliveries(h.db).every((d) => d.next_retry_at === new Date(h.clock.now + 15 * MIN).toISOString()),
    "second failure backs off to 15 minutes",
  );
  ok("3. rate-limit rejection -> paced retries with exponential backoff (5m, 15m, ...)");
}

/* ------------------------------------------------------------------------ */
/* 4. Temporary network failure (throwing transport) -> retry                */
/* ------------------------------------------------------------------------ */
{
  let throws = 1;
  const h = harness({
    sendEmail: async () => {
      if (throws-- > 0) throw new Error("fetch failed: ECONNRESET");
      return { messageId: "re_net_1" };
    },
  });
  await seedTx(h.db, h.clock, "ref_4");
  const r = await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_4",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  assert.equal(r.sent, false);
  assert.equal(deliveries(h.db)[0].status, "failed");
  assert.match(deliveries(h.db)[0].last_error, /ECONNRESET/);
  h.advance(5 * MIN);
  const due = await processDueRetries(h.db, h.deps);
  assert.equal(due.sent, 1);
  assert.equal(deliveries(h.db)[0].status, "accepted");
  ok("4. network failure (thrown error) is recorded and retried successfully");
}

/* ------------------------------------------------------------------------ */
/* 5. Delivery delay -> no premature resend; status resolves via provider    */
/* ------------------------------------------------------------------------ */
{
  let providerRead = { lastEvent: "delivery_delayed" };
  const h = harness({ getResendEmailStatus: async () => providerRead });
  await seedTx(h.db, h.clock, "ref_5");
  await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_5",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  const sendsAfterInitial = h.calls.sends.length;
  h.advance(1 * HOUR);
  await runPurchaseEmailMonitor(h.db, h.deps);
  assert.equal(h.calls.sends.length, sendsAfterInitial, "no resend while merely delayed");
  h.advance(24 * HOUR);
  const stale1 = await resolveStaleDeliveries(h.db, h.deps);
  assert.equal(stale1.stillPending, 1);
  assert.equal(deliveries(h.db)[0].status, "delayed");
  assert.equal(h.calls.sends.length, sendsAfterInitial, "delayed status never triggers a resend");
  providerRead = { lastEvent: "delivered" };
  const stale2 = await resolveStaleDeliveries(h.db, h.deps);
  assert.equal(stale2.resolved, 1);
  assert.equal(deliveries(h.db)[0].status, "delivered");
  assert.equal(h.calls.sends.length, sendsAfterInitial);
  ok("5. delivery delay -> monitored, resolved via provider API, never resent early");
}

/* 5b. Provider confirms the message is gone -> resend becomes safe. */
{
  const h = harness({ getResendEmailStatus: async () => ({ lastEvent: "not_found" }) });
  await seedTx(h.db, h.clock, "ref_5b");
  await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_5b",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  h.advance(25 * HOUR);
  const stale = await resolveStaleDeliveries(h.db, h.deps);
  assert.equal(stale.resolved, 1);
  assert.equal(deliveries(h.db)[0].status, "failed");
  assert.ok(deliveries(h.db)[0].next_retry_at, "confirmed non-delivery schedules a resend");
  const due = await processDueRetries(h.db, h.deps);
  assert.equal(due.sent, 1);
  ok("5b. provider-confirmed non-delivery (not_found) -> resend is scheduled and sent");
}

/* ------------------------------------------------------------------------ */
/* 6. Permanent bounce -> flagged, no resend loop, enrolment intact          */
/* ------------------------------------------------------------------------ */
{
  const h = harness();
  await seedTx(h.db, h.clock, "ref_6");
  await seedEnrolment(h.db);
  await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_6",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  const applied = await applyResendDeliveryEvent(h.db, h.deps, {
    type: "email.bounced",
    data: { email_id: "re_msg_1", bounce: { type: "Permanent", message: "Mailbox does not exist" } },
  });
  assert.equal(applied.handled, true);
  const row = deliveries(h.db)[0];
  assert.equal(row.status, "bounced");
  assert.equal(row.flagged_for_intervention, true);
  assert.equal(row.next_retry_at, null);
  assert.match(row.last_error, /Mailbox does not exist/);
  const sends = h.calls.sends.length;
  h.advance(48 * HOUR);
  await runPurchaseEmailMonitor(h.db, h.deps);
  assert.equal(h.calls.sends.length, sends, "bounced recipients are never auto-resent");
  assert.equal(h.db.t("enrollments").length, 1, "enrolment is preserved after a bounce");
  ok("6. permanent bounce -> flagged for intervention, no resend loop, enrolment intact");
}

/* ------------------------------------------------------------------------ */
/* 7. Suppressed recipient -> no send attempt, flagged                       */
/* ------------------------------------------------------------------------ */
{
  const h = harness();
  await seedTx(h.db, h.clock, "ref_7");
  await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_7",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  await applyResendDeliveryEvent(h.db, h.deps, { type: "email.suppressed", data: { email_id: "re_msg_1" } });
  assert.equal(deliveries(h.db)[0].status, "suppressed");
  assert.equal(deliveries(h.db)[0].flagged_for_intervention, true);
  const sends = h.calls.sends.length;
  const again = await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_7",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  assert.equal(again.sent, false);
  assert.equal(again.reason, "suppressed");
  h.advance(72 * HOUR);
  await runPurchaseEmailMonitor(h.db, h.deps);
  assert.equal(h.calls.sends.length, sends, "suppressed recipients are never sent to again");
  ok("7. suppressed recipient -> flagged, every later send path refuses");
}

/* ------------------------------------------------------------------------ */
/* 8. Duplicate Paystack webhook -> one logical email, one send              */
/* ------------------------------------------------------------------------ */
{
  const h = harness();
  await seedTx(h.db, h.clock, "ref_8");
  const params = {
    transactionReference: "ref_8",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  };
  const first = await sendPurchaseEmailTracked(h.db, h.deps, params);
  const second = await sendPurchaseEmailTracked(h.db, h.deps, params);
  assert.equal(first.sent, true);
  assert.equal(second.sent, false, "duplicate fulfilment must not send a second copy");
  assert.equal(h.calls.sends.length, 1);
  assert.equal(deliveries(h.db).length, 1);
  assert.equal(attempts(h.db).length, 1);
  ok("8. duplicate webhook/fulfilment -> one logical record, exactly one send");
}

/* ------------------------------------------------------------------------ */
/* 9. Duplicate reconciliation runs -> idempotent                            */
/* ------------------------------------------------------------------------ */
{
  const h = harness();
  await seedProfile(h.db);
  await seedTx(h.db, h.clock, "ref_9");
  await seedEnrolment(h.db);
  const first = await reconcilePurchaseEmails(h.db, h.deps);
  assert.equal(first.emailsCreated, 2, "missing access + receipt records are created and sent");
  const sendsAfterFirst = h.calls.sends.length;
  const second = await reconcilePurchaseEmails(h.db, h.deps);
  assert.equal(second.emailsCreated, 0);
  assert.equal(h.calls.sends.length, sendsAfterFirst, "second run sends nothing new");
  assert.equal(deliveries(h.db).length, 2);
  ok("9. duplicate reconciliation runs -> no duplicate records, no duplicate sends");
}

/* ------------------------------------------------------------------------ */
/* 10. Concurrent retry workers -> single send (claim lock)                  */
/* ------------------------------------------------------------------------ */
{
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = harness({
    sendEmail: async () => {
      await gate;
      return { messageId: "re_race_1" };
    },
  });
  await seedTx(h.db, h.clock, "ref_10");
  const row = await ensurePurchaseEmailRecord(h.db, h.deps, {
    transactionReference: "ref_10",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
  });
  await h.db.from("purchase_email_deliveries").update({
    status: "failed",
    attempt_count: 1,
    next_retry_at: new Date(h.clock.now - 1000).toISOString(),
    updated_at: new Date(h.clock.now - 1000).toISOString(),
  }).eq("id", row.id);
  const w1 = processDueRetries(h.db, h.deps);
  const w2 = processDueRetries(h.db, h.deps);
  await new Promise((r) => setTimeout(r, 25));
  release();
  const [r1, r2] = await Promise.all([w1, w2]);
  assert.equal(h.calls.sends.length, 1, "exactly one worker may send the retry");
  assert.equal(r1.sent + r2.sent, 1);
  assert.equal(deliveries(h.db)[0].attempt_count, 2);
  ok("10. concurrent retry workers -> claim lock allows exactly one send");
}

/* ------------------------------------------------------------------------ */
/* 11. Enrolment succeeds while email delivery fails                         */
/* ------------------------------------------------------------------------ */
{
  const h = harness({ sendEmail: async () => ({ error: "Resend 500" }) });
  await seedTx(h.db, h.clock, "ref_11");
  await seedEnrolment(h.db); // enrolment is committed before the email step
  const r = await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_11",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  assert.equal(r.sent, false);
  assert.equal(h.db.t("enrollments").length, 1, "email failure never rolls back enrolment");
  assert.equal(deliveries(h.db)[0].status, "failed");
  ok("11. enrolment stands while the email send fails (fulfilment is email-independent)");
}

/* ------------------------------------------------------------------------ */
/* 12. Manual administrator resend — guards + happy path                     */
/* ------------------------------------------------------------------------ */
{
  // Unverified payment refused.
  const h1 = harness({ verifyPaystack: async () => ({ status: "abandoned", amount: PRICE, currency: "NGN" }) });
  await seedProfile(h1.db);
  await seedTx(h1.db, h1.clock, "ref_12a");
  await seedEnrolment(h1.db);
  const r1 = await resendPurchaseAccessEmail(h1.db, h1.deps, "ref_12a", { actor: "admin-1" });
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "payment_not_verified");
  assert.equal(h1.calls.sends.length, 0);

  // Verification unavailable refused (never guess).
  const h2 = harness({ verifyPaystack: async () => null });
  await seedProfile(h2.db);
  await seedTx(h2.db, h2.clock, "ref_12b");
  await seedEnrolment(h2.db);
  const r2 = await resendPurchaseAccessEmail(h2.db, h2.deps, "ref_12b", { actor: "admin-1" });
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "verification_unavailable");

  // Amount mismatch refused.
  const h3 = harness({ verifyPaystack: async () => ({ status: "success", amount: 500_000, currency: "NGN" }) });
  await seedProfile(h3.db);
  await seedTx(h3.db, h3.clock, "ref_12c");
  await seedEnrolment(h3.db);
  const r3 = await resendPurchaseAccessEmail(h3.db, h3.deps, "ref_12c", { actor: "admin-1" });
  assert.equal(r3.ok, false);
  assert.equal(r3.error, "amount_mismatch");
  assert.equal(h3.calls.sends.length, 0);

  // Missing enrolment refused (repair is reconciliation's job, not the resend's).
  const h4 = harness();
  await seedProfile(h4.db);
  await seedTx(h4.db, h4.clock, "ref_12d");
  const r4 = await resendPurchaseAccessEmail(h4.db, h4.deps, "ref_12d", { actor: "admin-1" });
  assert.equal(r4.ok, false);
  assert.equal(r4.error, "enrolment_missing");
  assert.equal(h4.db.t("enrollments").length, 0, "manual resend never creates an enrolment");

  // Already delivered refused.
  const h5 = harness();
  await seedProfile(h5.db);
  await seedTx(h5.db, h5.clock, "ref_12e");
  await seedEnrolment(h5.db);
  await sendPurchaseEmailTracked(h5.db, h5.deps, {
    transactionReference: "ref_12e",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  await applyResendDeliveryEvent(h5.db, h5.deps, { type: "email.delivered", data: { email_id: "re_msg_1" } });
  const sends5 = h5.calls.sends.length;
  const r5 = await resendPurchaseAccessEmail(h5.db, h5.deps, "ref_12e", { actor: "admin-1" });
  assert.equal(r5.ok, false);
  assert.equal(r5.error, "already_delivered");
  assert.equal(h5.calls.sends.length, sends5);

  // Suppressed refused.
  const h6 = harness();
  await seedProfile(h6.db);
  await seedTx(h6.db, h6.clock, "ref_12f");
  await seedEnrolment(h6.db);
  await sendPurchaseEmailTracked(h6.db, h6.deps, {
    transactionReference: "ref_12f",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  await applyResendDeliveryEvent(h6.db, h6.deps, { type: "email.suppressed", data: { email_id: "re_msg_1" } });
  const r6 = await resendPurchaseAccessEmail(h6.db, h6.deps, "ref_12f", { actor: "admin-1" });
  assert.equal(r6.ok, false);
  assert.equal(r6.error, "recipient_suppressed");

  // Happy path: failed delivery + verified payment + enrolment -> resend + audit.
  const h7 = harness({ sendEmail: async () => ({ messageId: "re_manual_1" }) });
  await seedProfile(h7.db);
  await seedTx(h7.db, h7.clock, "ref_12g");
  await seedEnrolment(h7.db);
  const failedRow = await ensurePurchaseEmailRecord(h7.db, h7.deps, {
    transactionReference: "ref_12g",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
  });
  await h7.db.from("purchase_email_deliveries").update({
    status: "failed",
    attempt_count: 1,
    last_error: "provider down",
    next_retry_at: new Date(h7.clock.now + HOUR).toISOString(),
    updated_at: new Date(h7.clock.now).toISOString(),
  }).eq("id", failedRow.id);
  const r7 = await resendPurchaseAccessEmail(h7.db, h7.deps, "ref_12g", { actor: "admin-9" });
  assert.equal(r7.ok, true);
  assert.equal(r7.messageId, "re_manual_1");
  assert.equal(deliveries(h7.db)[0].status, "accepted");
  assert.equal(deliveries(h7.db)[0].attempt_count, 2);
  assert.equal(h7.db.t("transactions").length, 1, "manual resend never creates a payment");
  assert.equal(h7.db.t("enrollments").length, 1, "manual resend never creates an enrolment");
  assert.ok(h7.calls.audits.some((a) => a.action === "purchase_email_manual_resend" && a.metadata?.actor === "admin-9" && a.metadata?.ok === true), "manual resend is audited with the actor");
  ok("12. manual resend guards (unverified / unavailable / amount / enrolment / delivered / suppressed) + audited happy path");
}

/* ------------------------------------------------------------------------ */
/* 13. Already-delivered email is never resent (any path)                    */
/* ------------------------------------------------------------------------ */
{
  const h = harness();
  await seedProfile(h.db);
  await seedTx(h.db, h.clock, "ref_13");
  await seedEnrolment(h.db);
  await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_13",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  await applyResendDeliveryEvent(h.db, h.deps, { type: "email.delivered", data: { email_id: "re_msg_1" } });
  const accessSends = () => h.calls.sends.filter((s) => s.subject === "Your course access is ready").length;
  assert.equal(accessSends(), 1);
  const again = await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_13",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  assert.equal(again.reason, "already_delivered");
  h.advance(96 * HOUR);
  await runPurchaseEmailMonitor(h.db, h.deps);
  assert.equal(accessSends(), 1, "delivered access email is never resent by any path");
  const accessRows = deliveries(h.db).filter((d) => d.email_type === "paystack_course_access");
  assert.equal(accessRows.length, 1);
  assert.equal(accessRows[0].status, "delivered");
  assert.equal(accessRows[0].attempt_count, 1);
  ok("13. already-delivered email is never resent (send path, worker, reconciliation)");
}

/* ------------------------------------------------------------------------ */
/* 14. Successful payment with missing enrolment -> verified repair only     */
/* ------------------------------------------------------------------------ */
{
  const h = harness();
  await seedProfile(h.db);
  await seedTx(h.db, h.clock, "ref_14");
  // No enrolment seeded: reconciliation must repair via the verified path.
  const summary = await reconcilePurchaseEmails(h.db, h.deps);
  assert.deepEqual(h.calls.repairs, ["ref_14"]);
  assert.equal(summary.enrolmentsRepaired, 1);
  assert.equal(h.db.t("enrollments").length, 1);
  ok("14. success + missing enrolment -> reconciliation repairs through the verified fulfilment path");
}

/* ------------------------------------------------------------------------ */
/* 15. Reconciliation repairs a missing purchase email                       */
/* ------------------------------------------------------------------------ */
{
  const h = harness();
  await seedProfile(h.db);
  await seedTx(h.db, h.clock, "ref_15"); // external source, no access_email_sent_at marker
  await seedEnrolment(h.db);
  assert.equal(deliveries(h.db).length, 0);
  const summary = await reconcilePurchaseEmails(h.db, h.deps);
  assert.equal(summary.emailsCreated, 2);
  const access = deliveries(h.db).find((d) => d.email_type === "paystack_course_access");
  const receipt = deliveries(h.db).find((d) => d.email_type === "payment_receipt");
  assert.equal(access.status, "accepted");
  assert.ok(access.provider_message_id, "message id is stored for later delivery events");
  assert.equal(receipt.status, "accepted");
  ok("15. reconciliation creates missing logical records and sends the purchase emails");
}

/* ------------------------------------------------------------------------ */
/* Regression: abandoned payment is never enrolled or emailed                */
/* ------------------------------------------------------------------------ */
{
  const h = harness();
  await seedProfile(h.db);
  await seedTx(h.db, h.clock, "ref_abandoned", { status: "pending", paystack_data: { source: "paystack_payment_page" } });
  await runPurchaseEmailMonitor(h.db, h.deps);
  assert.equal(h.calls.repairs.length, 0, "pending/abandoned payments are never enrolment-repaired");
  assert.equal(h.calls.sends.length, 0, "pending/abandoned payments are never emailed");
  assert.equal(h.db.t("enrollments").length, 0);
  assert.equal(deliveries(h.db).length, 0);
  ok("regression: abandoned/pending payment -> no enrolment, no email, no record");
}

/* ------------------------------------------------------------------------ */
/* Regression: already-owned course is never double-enrolled                 */
/* ------------------------------------------------------------------------ */
{
  const h = harness();
  await seedProfile(h.db);
  await seedTx(h.db, h.clock, "ref_owned");
  await seedEnrolment(h.db);
  const summary = await reconcilePurchaseEmails(h.db, h.deps);
  assert.equal(summary.enrolmentsRepaired, 0);
  assert.equal(h.calls.repairs.length, 0, "existing enrolment is left alone (already-owned)");
  assert.equal(h.db.t("enrollments").length, 1);
  ok("regression: already-owned course -> no repair attempt, no duplicate enrolment");
}

/* ------------------------------------------------------------------------ */
/* Held payments: surfaced + refulfilment attempted, never guessed           */
/* ------------------------------------------------------------------------ */
{
  const h = harness();
  await seedTx(h.db, h.clock, "ref_held", {
    status: "pending",
    student_id: null,
    paystack_data: { source: "paystack_payment_page", fulfillment_status: "attribution_required" },
  });
  const summary = await reconcilePurchaseEmails(h.db, h.deps);
  assert.equal(summary.heldCount, 1, "held rows are counted for admin alerts");
  assert.deepEqual(h.calls.held, ["ref_held"], "held rows go through the existing re-verifying fulfilment");
  assert.equal(summary.heldStillHeld, 1, "without conclusive evidence the row stays held");
  assert.equal(h.db.t("enrollments").length, 0, "held payments are never enrolled by guessing");
  ok("held payments -> re-verified via existing path, kept held without evidence, count surfaced");
}

/* ------------------------------------------------------------------------ */
/* Retry exhaustion -> flagged for intervention, retries stop                */
/* ------------------------------------------------------------------------ */
{
  const h = harness({ sendEmail: async () => ({ error: "still down" }) });
  await seedTx(h.db, h.clock, "ref_exhaust");
  await sendPurchaseEmailTracked(h.db, h.deps, {
    transactionReference: "ref_exhaust",
    emailType: "paystack_course_access",
    recipient: "buyer@example.com",
    courseId: COURSE,
    studentId: STUDENT,
    preRendered: rendered,
  });
  for (let i = 0; i < MAX_SEND_ATTEMPTS + 2; i += 1) {
    h.advance(13 * HOUR);
    await processDueRetries(h.db, h.deps);
  }
  const row = deliveries(h.db)[0];
  assert.equal(row.attempt_count, MAX_SEND_ATTEMPTS);
  assert.equal(row.flagged_for_intervention, true);
  assert.equal(row.next_retry_at, null, "exhausted records stop retrying and wait for a human");
  assert.equal(attempts(h.db).length, MAX_SEND_ATTEMPTS);
  ok("retry exhaustion -> attempts capped, record flagged for intervention");
}

/* ------------------------------------------------------------------------ */
/* 16. Alternative-email account recovery                                    */
/* ------------------------------------------------------------------------ */
{
  const NEW_EMAIL = "new-address@example.com";
  const recoveryHarness = (overrides = {}) => {
    const h = harness({
      renderAccessEmail: async (tx) => ({
        to: NEW_EMAIL,
        subject: "Your DigitalSkillX login and course access",
        html: `<p>access ${tx.reference}</p>`,
      }),
      ...overrides,
    });
    h.calls.emailUpdates = [];
    h.deps.updateAccountEmail = async (studentId, newEmail) => {
      h.calls.emailUpdates.push({ studentId, newEmail });
      await h.db.from("profiles").update({ email: newEmail }).eq("id", studentId);
      return { ok: true };
    };
    return h;
  };
  const seedSuppressed = async (h, reference) => {
    await seedProfile(h.db);
    await seedTx(h.db, h.clock, reference);
    await seedEnrolment(h.db);
    await sendPurchaseEmailTracked(h.db, h.deps, {
      transactionReference: reference,
      emailType: "paystack_course_access",
      recipient: "buyer@example.com",
      courseId: COURSE,
      studentId: STUDENT,
      preRendered: rendered,
    });
    await applyResendDeliveryEvent(h.db, h.deps, { type: "email.suppressed", data: { email_id: "re_msg_1" } });
  };
  const attest = { newEmail: NEW_EMAIL, actor: "admin-7", paymentVerified: true, identityVerified: true };

  // Attestation is mandatory.
  {
    const h = recoveryHarness();
    await seedSuppressed(h, "ref_16a");
    const r = await recoverPurchaseAccessWithNewEmail(h.db, h.deps, "ref_16a", { ...attest, identityVerified: false });
    assert.equal(r.ok, false);
    assert.equal(r.error, "verification_required");
    assert.equal(h.calls.emailUpdates.length, 0);
    assert.equal(deliveries(h.db)[0].recipient, "buyer@example.com");
  }

  // Without the server dep the recovery refuses to run.
  {
    const h = harness();
    await seedSuppressed(h, "ref_16b");
    const r = await recoverPurchaseAccessWithNewEmail(h.db, h.deps, "ref_16b", attest);
    assert.equal(r.ok, false);
    assert.equal(r.error, "recovery_unavailable");
  }

  // Happy path: suppressed buyer recovered to a new address.
  {
    const h = recoveryHarness();
    await seedSuppressed(h, "ref_16c");
    const sendsBefore = h.calls.sends.length;
    const r = await recoverPurchaseAccessWithNewEmail(h.db, h.deps, "ref_16c", attest);
    assert.equal(r.ok, true);
    assert.deepEqual(h.calls.emailUpdates, [{ studentId: STUDENT, newEmail: NEW_EMAIL }]);
    const row = deliveries(h.db)[0];
    assert.equal(row.recipient, NEW_EMAIL);
    assert.equal(row.status, "accepted");
    assert.ok(row.recovered_at, "recovery is stamped on the record");
    assert.equal(row.recovered_to, NEW_EMAIL);
    assert.equal(row.flagged_for_intervention, false, "intervention performed clears the flag");
    assert.equal(h.calls.sends.length, sendsBefore + 1);
    assert.equal(h.calls.sends[h.calls.sends.length - 1].to, NEW_EMAIL, "fresh access email goes to the new address only");
    assert.equal(h.db.t("profiles")[0].email, NEW_EMAIL);
    assert.equal(h.db.t("transactions").length, 1, "recovery never creates a payment");
    assert.equal(h.db.t("enrollments").length, 1, "recovery never creates an enrolment");
    assert.ok(
      h.calls.audits.some((a) => a.action === "purchase_email_recovery_email_change" && a.metadata?.ok === true && a.metadata?.new_recipient === "new***@example.com"),
      "recovery is audited with a masked recipient",
    );

    // One recovery per purchase.
    const r2 = await recoverPurchaseAccessWithNewEmail(h.db, h.deps, "ref_16c", { ...attest, newEmail: "third@example.com" });
    assert.equal(r2.ok, false);
    assert.equal(r2.error, "already_recovered");
    assert.equal(h.calls.emailUpdates.length, 1);
  }

  // Delivered purchases are refused; another student's address is refused;
  // the same address is refused.
  {
    const h = recoveryHarness();
    await seedProfile(h.db);
    await seedTx(h.db, h.clock, "ref_16d");
    await seedEnrolment(h.db);
    await sendPurchaseEmailTracked(h.db, h.deps, {
      transactionReference: "ref_16d",
      emailType: "paystack_course_access",
      recipient: "buyer@example.com",
      courseId: COURSE,
      studentId: STUDENT,
      preRendered: rendered,
    });
    await applyResendDeliveryEvent(h.db, h.deps, { type: "email.delivered", data: { email_id: "re_msg_1" } });
    const r = await recoverPurchaseAccessWithNewEmail(h.db, h.deps, "ref_16d", attest);
    assert.equal(r.ok, false);
    assert.equal(r.error, "already_delivered");
    assert.equal(h.calls.emailUpdates.length, 0);

    const h2 = recoveryHarness();
    await seedSuppressed(h2, "ref_16e");
    await h2.db.from("profiles").insert({ id: "99999999-8888-7777-6666-555555555555", email: NEW_EMAIL, full_name: "Other Student" });
    const r2 = await recoverPurchaseAccessWithNewEmail(h2.db, h2.deps, "ref_16e", attest);
    assert.equal(r2.ok, false);
    assert.equal(r2.error, "email_in_use");
    assert.equal(h2.calls.emailUpdates.length, 0);

    const h3 = recoveryHarness();
    await seedSuppressed(h3, "ref_16f");
    const r3 = await recoverPurchaseAccessWithNewEmail(h3.db, h3.deps, "ref_16f", { ...attest, newEmail: "buyer@example.com" });
    assert.equal(r3.ok, false);
    assert.equal(r3.error, "email_unchanged");
  }
  ok("16. account recovery: attestation + Paystack guards, one-per-purchase, collision/delivered refusals, audited happy path");
}

/* ------------------------------------------------------------------------ */
/* Source wiring checks                                                      */
/* ------------------------------------------------------------------------ */
{
  const migration = src("supabase/migrations/0060_purchase_email_deliveries.sql");
  assert.match(migration, /unique \(transaction_reference, email_type\)/);
  assert.match(migration, /provider_message_id/);
  assert.match(migration, /purchase_email_attempts/);
  ok("migration 0060: unique (reference, type) + attempts history present");
}
{
  const webhook = src("app/api/webhooks/resend/route.ts");
  assert.match(webhook, /applyResendDeliveryEvent/);
  assert.match(webhook, /handleResendEvent/, "payment-recovery webhook handling preserved");
  ok("resend webhook: recovery handling preserved, purchase events applied");
}
{
  const cron = src("app/api/cron/purchase-email-monitor/route.ts");
  assert.match(cron, /runPurchaseEmailMonitor/);
  assert.match(cron, /verifyCronSecret/);
  const start = src("scripts/start.mjs");
  assert.match(start, /purchase-email-scheduler\.mjs/);
  const docker = src("Dockerfile");
  assert.match(docker, /purchase-email-scheduler\.mjs/);
  ok("monitor job registered: cron route + in-container scheduler + Dockerfile");
}
{
  const systemEmail = src("lib/system-email.ts");
  assert.match(systemEmail, /sendPurchaseEmailViaMonitor/);
  const triggers = src("lib/system-email-triggers.ts");
  assert.match(triggers, /transactionReference/);
  const page = src("app/(admin)/admin/(panel)/purchase-emails/page.tsx");
  assert.match(page, /Resend Purchase Email/);
  ok("send path + admin UI wiring present");
}
{
  const migration = src("supabase/migrations/0062_purchase_email_recovery.sql");
  assert.match(migration, /recovered_to/);
  assert.match(migration, /recovered_at/);
  const page = src("app/(admin)/admin/(panel)/purchase-emails/page.tsx");
  assert.match(page, /Recover access with an alternative email/);
  assert.match(page, /recoverPurchaseEmailAction/);
  const actions = src("app/(admin)/admin/(panel)/purchase-emails/actions.ts");
  assert.match(actions, /recoverPurchaseAccessEmail/);
  const server = src("lib/purchase-email/server.ts");
  assert.match(server, /updateAccountEmail/);
  assert.match(server, /updateUserById/);
  ok("account recovery wiring: migration 0062 + admin form + server identity update");
}

console.log(`\n${passed} checks passed — purchase email monitoring suite`);
