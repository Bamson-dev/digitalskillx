#!/usr/bin/env node
/** Buyer access requests: products, validation, Telegram text and reminders. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  cleanProductKeys,
  courseIdsForProducts,
  decidedKeyboard,
  isBotToken,
  parseAccessRequest,
  parseCallbackData,
  pendingKeyboard,
  productsKey,
  reminderDue,
  requestMessage,
} from "../../lib/access-requests-shared.ts";

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

// What each purchase opens
const COURSE = "84f1bf64-209e-4b1a-adca-8fa40dd3a053";
const KIT = "cfc7540d-abe2-4025-aed5-7b8df65942e0";
const VAULT = "dd37c19c-2f01-4be2-b7bb-5723b6188cc7";
assert.deepEqual(courseIdsForProducts(["course"]), [COURSE]);
assert.deepEqual(courseIdsForProducts(["bundle"]), [COURSE, KIT]);
assert.deepEqual(courseIdsForProducts(["vault"]), [VAULT]);
assert.deepEqual(courseIdsForProducts(["bundle", "vault"]), [COURSE, KIT, VAULT]);
assert.deepEqual(cleanProductKeys(["course", "bundle", "x"]), ["bundle"]);
assert.equal(productsKey(["vault", "bundle"]), "bundle+vault");

// Form input
const good = parseAccessRequest({ name: " Ada  Test ", email: " ADA@Example.com ", products: ["vault"] });
assert.ok(good.ok);
assert.deepEqual(good.value, { fullName: "Ada Test", email: "ada@example.com", productKeys: ["vault"] });
for (const bad of [null, {}, { name: "Ada", email: "no", products: ["vault"] }, { name: "Ada", email: "a@b.co", products: [] }]) {
  assert.equal(parseAccessRequest(bad).ok, false);
}

// Telegram
const row = {
  id: "0b6f3c1e-1111-4111-8111-111111111111",
  full_name: "A <b>&", email: "a@b.co", product_keys: ["course"], products_key: "course",
  status: "pending", decided_via: null, decided_at: null, result_note: null, last_error: null,
  notified_at: null, telegram_messages: [], reminder_count: 0, last_reminded_at: null,
  created_at: "2027-01-02T10:00:00.000Z",
};
assert.match(requestMessage(row), /A &lt;b&gt;&amp;/);
const [approve, reject] = pendingKeyboard(row.id).inline_keyboard[0];
assert.deepEqual(parseCallbackData(approve.callback_data), { action: "approve", id: row.id });
assert.deepEqual(parseCallbackData(reject.callback_data), { action: "reject", id: row.id });
assert.ok(approve.callback_data.length <= 64); // Telegram limit
assert.equal(parseCallbackData("a:1 or 1=1"), null);
assert.equal(decidedKeyboard({ ...row, status: "approved" }).inline_keyboard.length, 0);
assert.equal(isBotToken("junk"), false);

// Reminders: 30 minutes, then every 3 hours, 8 at most
const t0 = Date.parse(row.created_at);
const min = 60_000;
assert.equal(reminderDue(row, t0 + 29 * min), false);
assert.equal(reminderDue(row, t0 + 30 * min), true);
const once = { ...row, reminder_count: 1, last_reminded_at: new Date(t0 + 30 * min).toISOString() };
assert.equal(reminderDue(once, t0 + 209 * min), false);
assert.equal(reminderDue(once, t0 + 210 * min), true);
assert.equal(reminderDue({ ...once, reminder_count: 8 }, t0 + 9999 * min), false);
assert.equal(reminderDue({ ...row, status: "approved" }, t0 + 9999 * min), false);

// Wiring that must not be lost
const hook = read("app/api/webhooks/access-bot/route.ts");
assert.match(hook, /x-telegram-bot-api-secret-token/);
assert.match(hook, /config\?\.owner_chat_id/);
const server = read("lib/access-requests.ts");
assert.match(server, /grantAccess\(/); // same path as the private link
assert.doesNotMatch(server, /createUser|\.from\("enrollments"\)/);
assert.match(server, /\.in\("status", \["pending", "rejected"\]\)/); // claim before granting
assert.match(read("db/migrations/0080_access_requests.sql"), /access_bot_config enable row level security/);
assert.match(read("lib/supabase/middleware.ts"), /"\/get-access"/);
assert.match(read("scripts/access-safety-scheduler.mjs"), /\/api\/cron\/access-requests/);
for (const f of ["app/(admin)/admin/(panel)/access-requests/actions.ts", "app/(admin)/admin/(panel)/access-requests/page.tsx"]) {
  assert.match(read(f), /requireAdmin\(\)/);
}
console.log("PASS access requests");
