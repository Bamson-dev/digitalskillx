/**
 * Access requests: pure rules shared by the page, the API, the Telegram bot
 * and the tests. No server imports here.
 */

const SIMPLE_ADS = "84f1bf64-209e-4b1a-adca-8fa40dd3a053";
const PROFIT_KIT = "cfc7540d-abe2-4025-aed5-7b8df65942e0";
const SALES_VAULT = "dd37c19c-2f01-4be2-b7bb-5723b6188cc7";

export const ACCESS_PRODUCTS = [
  { key: "course", title: "Simple Ads That Bring Buyers", price: "₦5,000", courseIds: [SIMPLE_ADS] },
  {
    key: "bundle",
    title: "Simple Ads That Bring Buyers + AI Ads Profit Kit",
    price: "₦9,999",
    courseIds: [SIMPLE_ADS, PROFIT_KIT],
  },
  { key: "vault", title: "Done-For-You Sales Vault", price: "₦9,999", courseIds: [SALES_VAULT] },
] as const;

export type AccessProductKey = (typeof ACCESS_PRODUCTS)[number]["key"];

export const REMINDER_FIRST_MINUTES = 30;
export const REMINDER_REPEAT_MINUTES = 180;
export const REMINDER_MAX = 8;
export const PROCESSING_STALE_MINUTES = 10;

const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/;

export function cleanProductKeys(raw: unknown): AccessProductKey[] {
  const given = Array.isArray(raw) ? raw.map(String) : [];
  const keys = ACCESS_PRODUCTS.filter((p) => given.includes(p.key)).map((p) => p.key as AccessProductKey);
  // The bundle already holds the course.
  return keys.includes("bundle") ? keys.filter((k) => k !== "course") : keys;
}

export function productsKey(keys: AccessProductKey[]): string {
  return [...keys].sort().join("+");
}

export function courseIdsForProducts(keys: AccessProductKey[]): string[] {
  return [...new Set(ACCESS_PRODUCTS.filter((p) => keys.includes(p.key)).flatMap((p) => [...p.courseIds]))];
}

export function productLines(keys: AccessProductKey[]): string[] {
  return ACCESS_PRODUCTS.filter((p) => keys.includes(p.key)).map((p) => `${p.title} (${p.price})`);
}

export type AccessRequestInput = { fullName: string; email: string; productKeys: AccessProductKey[] };

export function parseAccessRequest(
  body: unknown,
): { ok: true; value: AccessRequestInput } | { ok: false; error: string } {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const fullName = String(b.name ?? "").replace(/\s+/g, " ").trim();
  const email = String(b.email ?? "").trim().toLowerCase();
  const productKeys = cleanProductKeys(b.products);
  if (fullName.length < 2 || fullName.length > 100) return { ok: false, error: "Enter your full name." };
  if (email.length > 200 || !EMAIL_RE.test(email)) return { ok: false, error: "Enter the email you paid with." };
  if (!productKeys.length) return { ok: false, error: "Tick what you bought." };
  return { ok: true, value: { fullName, email, productKeys } };
}

/** Telegram HTML parse mode needs only these three escaped. */
export function tgEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export type AccessRequestRow = {
  id: string;
  full_name: string;
  email: string;
  product_keys: AccessProductKey[];
  products_key: string;
  status: "pending" | "processing" | "approved" | "rejected";
  decided_via: "telegram" | "admin" | null;
  decided_at: string | null;
  result_note: string | null;
  last_error: string | null;
  notified_at: string | null;
  telegram_messages: number[];
  reminder_count: number;
  last_reminded_at: string | null;
  created_at: string;
};

export function lagosTime(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "Africa/Lagos",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function details(r: AccessRequestRow): string {
  return [
    `Name: <b>${tgEscape(r.full_name)}</b>`,
    `Paid with: <code>${tgEscape(r.email)}</code>`,
    `Bought: ${productLines(r.product_keys).map(tgEscape).join(", ")}`,
    `Sent: ${lagosTime(r.created_at)}`,
  ].join("\n");
}

export function waitedText(createdAt: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - new Date(createdAt).getTime()) / 60_000));
  if (minutes < 2) return "1 minute";
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

export function requestMessage(
  r: AccessRequestRow,
  options: { earlier?: number; waited?: string } = {},
): string {
  const head = options.waited
    ? `<b>Still waiting: ${options.waited}</b>`
    : "<b>New access request</b>";
  const lines = [head, "", details(r)];
  if (options.earlier) {
    lines.push(`Earlier requests from this email: ${options.earlier}`);
  }
  if (r.last_error) lines.push("", `Last try failed: ${tgEscape(r.last_error)}`);
  lines.push("", "Check the payment on Nestuge, then tap Approve.");
  return lines.join("\n");
}

export function decidedMessage(r: AccessRequestRow): string {
  const head = r.status === "approved" ? "<b>Approved</b>" : "<b>Rejected</b>";
  const lines = [head, "", details(r)];
  if (r.result_note) lines.push("", tgEscape(r.result_note));
  if (r.status === "rejected") lines.push("", "Nothing was sent to the buyer. Tap below if this was a mistake.");
  return lines.join("\n");
}

export type BotKeyboard = { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };

export function pendingKeyboard(id: string): BotKeyboard {
  return {
    inline_keyboard: [[
      { text: "Approve", callback_data: `a:${id}` },
      { text: "Reject", callback_data: `r:${id}` },
    ]],
  };
}

export function decidedKeyboard(r: AccessRequestRow): BotKeyboard {
  return {
    inline_keyboard:
      r.status === "rejected" ? [[{ text: "Approve instead", callback_data: `a:${r.id}` }]] : [],
  };
}

export function parseCallbackData(raw: unknown): { action: "approve" | "reject"; id: string } | null {
  const m = /^([ar]):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(String(raw ?? ""));
  return m ? { action: m[1] === "a" ? "approve" : "reject", id: m[2] } : null;
}

/** Pending for 30 minutes, then every 3 hours, 8 reminders at most. */
export function reminderDue(
  r: Pick<AccessRequestRow, "status" | "created_at" | "last_reminded_at" | "reminder_count">,
  now: number,
): boolean {
  if (r.status !== "pending" || r.reminder_count >= REMINDER_MAX) return false;
  if (!r.last_reminded_at) return now - new Date(r.created_at).getTime() >= REMINDER_FIRST_MINUTES * 60_000;
  return now - new Date(r.last_reminded_at).getTime() >= REMINDER_REPEAT_MINUTES * 60_000;
}

export function isBotToken(raw: string): boolean {
  return /^\d{6,15}:[A-Za-z0-9_-]{30,60}$/.test(raw);
}
