import "server-only";
import { sendEmail } from "@/lib/email";
import { OWNER_ALERT_EMAIL } from "@/lib/access-self-heal";
import { secureLog } from "@/lib/secure-log";
import { isDuplicateKeyError } from "@/lib/paystack-external-claim";
import type { UnmatchedPaystackReason } from "@/lib/paystack-external-products";

/**
 * Record + owner alert for successful Paystack payments the external
 * catalog cannot map to a course, and for alert-only sales (Done-For-You
 * Business) that must never enrol. One row per reference in
 * unmatched_paystack_payments (migration 0078). The owner is alerted in
 * the same run that first records the payment, then at most once per
 * 24 hours while it stays open. Later runs retry matching; a payment
 * that finally matches and enrols is marked resolved.
 */

export type UnmatchedPaymentStatus = "unmatched" | "no_enrolment" | "resolved";

export type UnmatchedPaymentInput = {
  reference: string;
  status: Exclude<UnmatchedPaymentStatus, "resolved">;
  reason: UnmatchedPaystackReason | "alert_only_product";
  productKey?: string | null;
  candidateProductKeys?: string[];
  namedProductKeys?: string[];
  amountKobo: number;
  currency: string;
  customerEmail?: string | null;
  pageSlug?: string | null;
  pageName?: string | null;
  paidAt?: string | null;
};

export type UnmatchedOwnerAlert = (input: UnmatchedPaymentInput) => Promise<boolean>;

type Db = {
  from: (table: string) => any;
};

const REALERT_AFTER_MS = 24 * 60 * 60 * 1000;

function esc(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatNgn(amountKobo: number, currency: string): string {
  const major = amountKobo / 100;
  const formatted = major.toLocaleString("en-NG", {
    minimumFractionDigits: Number.isInteger(major) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return currency.toUpperCase() === "NGN" ? `₦${formatted}` : `${currency.toUpperCase()} ${formatted}`;
}

/** Default owner alert. Never throws: alerting must not break fulfilment. */
export const sendUnmatchedOwnerAlert: UnmatchedOwnerAlert = async (input) => {
  try {
    const alertOnly = input.status === "no_enrolment";
    const subject = alertOnly
      ? `Done-For-You sale: ${formatNgn(input.amountKobo, input.currency)} paid, manual fulfilment needed`
      : `Unmatched Paystack payment: ${formatNgn(input.amountKobo, input.currency)} needs attribution`;
    const rows: Array<[string, string]> = [
      ["Reference", input.reference],
      ["Amount", formatNgn(input.amountKobo, input.currency)],
      ...(input.customerEmail ? [["Buyer email", input.customerEmail] as [string, string]] : []),
      ...(input.productKey ? [["Product", input.productKey] as [string, string]] : []),
      ...(input.pageName ? [["Payment page name", input.pageName] as [string, string]] : []),
      ...(input.pageSlug ? [["Payment page slug", input.pageSlug] as [string, string]] : []),
      ["Reason", input.reason],
      ...((input.candidateProductKeys ?? []).length
        ? [["Amount matches", (input.candidateProductKeys ?? []).join(", ")] as [string, string]]
        : []),
      ...((input.namedProductKeys ?? []).length
        ? [["Evidence names", (input.namedProductKeys ?? []).join(", ")] as [string, string]]
        : []),
    ];
    const intro = alertOnly
      ? "A Done-For-You Digital Product Business payment succeeded. No course enrolment was made, by design. Fulfil this buyer manually."
      : "A successful Paystack payment could not be matched to a DigitalSkillX product, so nobody was enrolled on a guess. It is recorded and will be retried automatically; attribute it if it belongs to a course.";
    const sent = await sendEmail({
      to: OWNER_ALERT_EMAIL,
      subject,
      html: `<p>${esc(intro)}</p>${rows
        .map(([k, v]) => `<p><strong>${esc(k)}:</strong> ${esc(v)}</p>`)
        .join("")}`,
      text: `${intro}\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}`,
      allowInternal: true,
    });
    return Boolean(sent && "messageId" in sent);
  } catch (err) {
    secureLog("warn", "paystack/unmatched", "owner_alert_failed", {
      reference: input.reference,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
};

export type RecordUnmatchedResult = {
  recorded: boolean;
  alerted: boolean;
  status: UnmatchedPaymentStatus | null;
  error?: string;
};

/**
 * Insert or refresh the open record for a reference and alert the owner
 * when due (first sighting, or 24h since the last alert). A resolved
 * record is left alone: the payment was already handled.
 */
export async function recordUnmatchedPaystackPayment(
  admin: Db,
  input: UnmatchedPaymentInput,
  deps?: { alertOwner?: UnmatchedOwnerAlert; now?: () => number },
): Promise<RecordUnmatchedResult> {
  const alertOwner = deps?.alertOwner ?? sendUnmatchedOwnerAlert;
  const nowMs = deps?.now ? deps.now() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  try {
    const insert = await admin
      .from("unmatched_paystack_payments")
      .insert({
        reference: input.reference,
        status: input.status,
        reason: input.reason,
        product_key: input.productKey ?? null,
        candidate_product_keys: input.candidateProductKeys ?? [],
        named_product_keys: input.namedProductKeys ?? [],
        amount_kobo: input.amountKobo,
        currency: input.currency,
        customer_email: input.customerEmail ?? null,
        page_slug: input.pageSlug ?? null,
        page_name: input.pageName ?? null,
        paid_at: input.paidAt ?? null,
        updated_at: nowIso,
      })
      .select("reference")
      .maybeSingle();

    let alertCount = 0;
    let lastAlertedAt: string | null = null;
    if (insert.error) {
      if (!isDuplicateKeyError(insert.error)) {
        return { recorded: false, alerted: false, status: null, error: insert.error.message };
      }
      const { data: existing, error: readError } = await admin
        .from("unmatched_paystack_payments")
        .select("status, retry_count, alert_count, owner_alerted_at")
        .eq("reference", input.reference)
        .maybeSingle();
      if (readError || !existing) {
        return {
          recorded: false,
          alerted: false,
          status: null,
          error: readError?.message ?? "Unmatched record missing after duplicate insert.",
        };
      }
      if (existing.status === "resolved") {
        return { recorded: true, alerted: false, status: "resolved" };
      }
      alertCount = Number(existing.alert_count ?? 0);
      lastAlertedAt = existing.owner_alerted_at ?? null;
      await admin
        .from("unmatched_paystack_payments")
        .update({
          status: input.status,
          reason: input.reason,
          product_key: input.productKey ?? null,
          candidate_product_keys: input.candidateProductKeys ?? [],
          named_product_keys: input.namedProductKeys ?? [],
          customer_email: input.customerEmail ?? null,
          page_slug: input.pageSlug ?? null,
          page_name: input.pageName ?? null,
          retry_count: Number(existing.retry_count ?? 0) + 1,
          last_retry_at: nowIso,
          updated_at: nowIso,
        })
        .eq("reference", input.reference);
    }

    const alertDue =
      !lastAlertedAt || nowMs - Date.parse(lastAlertedAt) >= REALERT_AFTER_MS;
    let alerted = false;
    if (alertDue) {
      alerted = await alertOwner(input);
      if (alerted) {
        await admin
          .from("unmatched_paystack_payments")
          .update({
            owner_alerted_at: nowIso,
            alert_count: alertCount + 1,
            updated_at: nowIso,
          })
          .eq("reference", input.reference);
      }
    }
    secureLog("warn", "paystack/unmatched", "payment_recorded", {
      reference: input.reference,
      status: input.status,
      reason: input.reason,
      alerted,
    });
    return { recorded: true, alerted, status: input.status };
  } catch (err) {
    return {
      recorded: false,
      alerted: false,
      status: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Mark a previously unmatched payment handled. Best effort, never throws. */
export async function resolveUnmatchedPaystackPayment(
  admin: Db,
  reference: string,
): Promise<void> {
  try {
    await admin
      .from("unmatched_paystack_payments")
      .update({
        status: "resolved",
        resolved_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("reference", reference)
      .in("status", ["unmatched", "no_enrolment"]);
  } catch {
    // The enrolment already succeeded; a stale open row only costs a retry
    // that will find the payment fulfilled and resolve it then.
  }
}

export type OpenUnmatchedPayment = {
  reference: string;
  status: Exclude<UnmatchedPaymentStatus, "resolved">;
  reason: string;
  product_key: string | null;
  amount_kobo: number;
  currency: string;
  customer_email: string | null;
  page_slug: string | null;
  page_name: string | null;
  owner_alerted_at: string | null;
  alert_count: number;
  retry_count: number;
};

/** Oldest open records first, for the reconcile retry run. */
export async function listOpenUnmatchedPaystackPayments(
  admin: Db,
  limit: number,
): Promise<OpenUnmatchedPayment[]> {
  try {
    const { data, error } = await admin
      .from("unmatched_paystack_payments")
      .select(
        "reference, status, reason, product_key, amount_kobo, currency, customer_email, page_slug, page_name, owner_alerted_at, alert_count, retry_count",
      )
      .in("status", ["unmatched", "no_enrolment"])
      .order("created_at", { ascending: true })
      .limit(limit);
    if (error || !data) return [];
    return data as OpenUnmatchedPayment[];
  } catch {
    return [];
  }
}
