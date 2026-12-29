import "server-only";
import { fulfillPaystackExternalCharge } from "@/lib/paystack-external-fulfillment";
import {
  PAYSTACK_EXTERNAL_PRODUCTS,
  amountAndCurrencyMatchProduct,
  configuredExternalCourseId,
  isForeignPaystackPayment,
  readExternalPaystackData,
  resolveExternalProductByKey,
} from "@/lib/paystack-external-products";
import { getPaystackSecretKey } from "@/lib/env-paystack";
import { verifyTransaction, type VerifiedTransaction } from "@/lib/paystack";
import {
  listOpenUnmatchedPaystackPayments,
  recordUnmatchedPaystackPayment,
  resolveUnmatchedPaystackPayment,
} from "@/lib/paystack-unmatched-payments";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { secureLog } from "@/lib/secure-log";

function asVerifiedOverride(raw: unknown): VerifiedTransaction | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const reference = typeof row.reference === "string" ? row.reference.trim() : "";
  const status = typeof row.status === "string" ? row.status : "";
  const amount = typeof row.amount === "number" ? row.amount : Number(row.amount);
  const currency = typeof row.currency === "string" ? row.currency : "";
  if (!reference || status !== "success" || !Number.isFinite(amount) || !currency) {
    return null;
  }

  const customer =
    row.customer && typeof row.customer === "object"
      ? (row.customer as VerifiedTransaction["customer"])
      : undefined;
  const metadata =
    row.metadata && typeof row.metadata === "object"
      ? (row.metadata as Record<string, string>)
      : {};
  const page =
    row.page && typeof row.page === "object"
      ? (row.page as VerifiedTransaction["page"])
      : null;
  const plan =
    row.plan && typeof row.plan === "object"
      ? (row.plan as VerifiedTransaction["plan"])
      : null;

  return {
    reference,
    status,
    amount,
    currency,
    metadata,
    customer,
    page,
    plan,
  };
}

/**
 * Re-run external Payment Page fulfillment for a Paystack reference.
 * Used to recover buyers who paid but never received enrollment/email
 * (e.g. when webhooks lacked page metadata and were previously ignored).
 */
export async function refulfillPaystackExternalByReference(
  referenceRaw: string,
  options?: {
    /**
     * Internal only. Data this process read from the Paystack API (for example a transaction
     * list row). Never pass request-body data here.
     */
    verifiedOverride?: unknown;
    forceEmail?: boolean;
    /** Operator or system product attribution. Paystack still verifies price and status. */
    attributedProductKey?: string;
    /**
     * Send the Meta Purchase if it was never recorded. Deduped by purchase_tracking_sent_at
     * and by event_id (the Paystack reference). Off for manual operator re-runs.
     */
    trackPurchase?: boolean;
  },
) {
  const reference = referenceRaw.trim();
  if (!reference) {
    return { ok: false as const, error: "Paystack reference is required.", status: 400 };
  }

  const admin = await createAdminClientAsync();
  const override = asVerifiedOverride(options?.verifiedOverride);
  if (override && override.reference !== reference) {
    return {
      ok: false as const,
      error: "Verified override reference does not match request reference.",
      status: 400,
    };
  }

  const verified = override ?? (await verifyTransaction(reference, admin));
  if (!verified) {
    return {
      ok: false as const,
      error: "Transaction could not be verified with Paystack.",
      status: 404,
    };
  }

  const result = await fulfillPaystackExternalCharge({
    reference,
    webhookEvent: override ? "admin.refulfill_override" : "admin.refulfill",
    webhookData: {
      reference,
      amount: verified.amount,
      currency: verified.currency,
      status: verified.status,
      metadata: verified.metadata as Record<string, unknown>,
      customer: verified.customer,
      page: verified.page,
      plan: verified.plan,
    },
    verifiedOverride: verified,
    forceEmail: options?.forceEmail === true,
    attributedProductKey: options?.attributedProductKey,
    skipPurchaseTracking: options?.trackPurchase !== true,
    admin,
  });

  if (!result.handled) {
    secureLog("warn", "paystack/refulfill", "not_external_product", {
      reference,
      amount: verified.amount,
      currency: verified.currency,
    });
    return {
      ok: false as const,
      error: "Verified payment does not match a DigitalSkillX Payment Page product.",
      status: 422,
      amount: verified.amount,
      currency: verified.currency,
    };
  }

  if (!result.ok) {
    return {
      ok: false as const,
      error: result.error,
      status: result.status,
      reference: result.reference,
      permanent: result.permanent,
      unmatched: result.unmatched ?? false,
    };
  }

  return {
    ok: true as const,
    reference: result.reference,
    alreadyFulfilled: result.alreadyFulfilled ?? false,
    productKey: result.productKey,
    courseId: result.courseId,
    studentId: result.studentId,
    alertOnly: "alertOnly" in result ? result.alertOnly : false,
    customerEmail: verified.customer?.email ?? verified.metadata?.buyer_email ?? null,
  };
}

type PaystackListRow = {
  reference?: string;
  status?: string;
  amount?: number;
  currency?: string;
  paid_at?: string;
  customer?: { email?: string; first_name?: string; last_name?: string };
  metadata?: Record<string, unknown>;
  page?: { slug?: string; name?: string } | null;
  plan?: { name?: string; plan_code?: string } | null;
};

export type BackfillExistingRow = {
  reference: string;
  status: string;
  paystack_data: unknown;
};

/**
 * Pick which scanned successful charges this run processes. Catalog-amount
 * charges go first so known buyers are never starved by unknown ones, but
 * every other successful charge is also processed: identification either
 * maps it (a new payment page whose name + amount clearly match a product)
 * or records it as unmatched and alerts the owner in the same run.
 * Skipped: settled rows, payments held for attribution/publish (reconcile
 * owns those), native-checkout rows (the native flow owns those), and
 * references already recorded as no-enrolment/resolved.
 */
export function selectBackfillCandidates(
  rows: PaystackListRow[],
  existing: BackfillExistingRow[],
  skipReferences: ReadonlySet<string>,
  limit: number,
): PaystackListRow[] {
  const settled = new Set<string>();
  for (const row of existing) {
    const meta = readExternalPaystackData(row.paystack_data);
    if (
      row.status === "success" ||
      meta?.fulfillment_status === "attribution_required" ||
      meta?.fulfillment_status === "awaiting_course_publish" ||
      // A transaction row with no external marker belongs to the native
      // checkout flow, never to Payment Page fulfilment.
      !meta
    ) {
      settled.add(row.reference);
    }
  }
  const successful = rows.filter(
    (row) =>
      row.status === "success" &&
      Boolean(row.reference) &&
      !settled.has(String(row.reference)) &&
      !skipReferences.has(String(row.reference)) &&
      // Another brand sharing this Paystack account: never ours, and it
      // must not consume this run's processing slots.
      !isForeignPaystackPayment(row.metadata),
  );
  const catalogAmount = (row: PaystackListRow) =>
    PAYSTACK_EXTERNAL_PRODUCTS.some((product) =>
      amountAndCurrencyMatchProduct(row.amount, row.currency, product),
    );
  return [
    ...successful.filter(catalogAmount),
    ...successful.filter((row) => !catalogAmount(row)),
  ].slice(0, limit);
}

/**
 * Find recent successful Paystack charges and fulfill any that are missing
 * enrollment/email. Charges that map to no catalog product are recorded
 * as unmatched and owner-alerted within this run, then retried on later
 * runs (here while recent, and from the unmatched table after that).
 */
export async function backfillRecentAiAppPayments(params?: {
  perPage?: number;
  limit?: number;
  forceEmail?: boolean;
  /** Total successful transactions to scan across pages (default 500). */
  maxScan?: number;
  /**
   * Only consider payments paid at or after this instant (the access safety
   * scheduler's 48h / nightly 30d windows). Sent to Paystack as the list
   * `from` filter and re-checked locally against paid_at, so a payment
   * outside the window is never fulfilled by a windowed run.
   */
  since?: Date;
}) {
  const admin = await createAdminClientAsync();
  const secret = await getPaystackSecretKey(admin);
  const perPage = Math.min(Math.max(params?.perPage ?? 50, 1), 100);
  const limit = Math.min(Math.max(params?.limit ?? 10, 1), 25);
  const maxScan = Math.min(Math.max(params?.maxScan ?? 500, perPage), 2000);
  const sinceMs =
    params?.since instanceof Date && Number.isFinite(params.since.getTime())
      ? params.since.getTime()
      : null;

  // Paginate the successful-transaction list instead of only reading the
  // first page: on busy days (or after an outage) a payment older than the
  // first 50 successes still has to be findable. Deduped by reference.
  const scannedRows: PaystackListRow[] = [];
  const seenRefs = new Set<string>();
  const maxPages = Math.ceil(maxScan / perPage);
  for (let page = 1; page <= maxPages; page += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let json: { status?: boolean; data?: PaystackListRow[]; message?: string };
    try {
      const listParams = new URLSearchParams({
        status: "success",
        perPage: String(perPage),
        page: String(page),
      });
      if (sinceMs !== null) listParams.set("from", new Date(sinceMs).toISOString());
      const res = await fetch(`https://api.paystack.co/transaction?${listParams.toString()}`, {
        headers: { Authorization: `Bearer ${secret}` },
        signal: controller.signal,
        cache: "no-store",
      });
      json = (await res.json()) as {
        status?: boolean;
        data?: PaystackListRow[];
        message?: string;
      };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : "Paystack list timed out.",
        status: 504,
      };
    } finally {
      clearTimeout(timer);
    }

    if (!json.status || !Array.isArray(json.data)) {
      return {
        ok: false as const,
        error: json.message ?? "Could not list Paystack transactions.",
        status: 502,
      };
    }

    for (const row of json.data) {
      const ref = String(row.reference ?? "");
      if (ref && seenRefs.has(ref)) continue;
      if (ref) seenRefs.add(ref);
      scannedRows.push(row);
    }
    if (json.data.length < perPage || scannedRows.length >= maxScan) break;
    // The list is newest-first: once a page ends before the window start,
    // later pages are older still. (Belt and braces if `from` is ignored.)
    if (sinceMs !== null) {
      const oldestPaidMs = Date.parse(String(json.data[json.data.length - 1]?.paid_at ?? ""));
      if (Number.isFinite(oldestPaidMs) && oldestPaidMs < sinceMs) break;
    }
  }
  const json = { status: true, data: scannedRows.slice(0, maxScan) };

  const paidAtMs = (row: PaystackListRow) => {
    const parsed = Date.parse(String(row.paid_at ?? ""));
    return Number.isFinite(parsed) ? parsed : null;
  };
  const inWindow = json.data.filter((row) => {
    if (row.status !== "success" || !row.reference) return false;
    // Local window re-check: a parseable paid_at before the window start is
    // out, whatever the list endpoint returned. Rows without paid_at were
    // already bounded by the `from` filter above.
    const paidMs = paidAtMs(row);
    return !(sinceMs !== null && paidMs !== null && paidMs < sinceMs);
  });
  const matching = inWindow.filter((row) =>
    PAYSTACK_EXTERNAL_PRODUCTS.some((product) =>
      amountAndCurrencyMatchProduct(row.amount, row.currency, product),
    ),
  );
  // Webhook-silence input: matched payments Paystack took in the last 6h.
  const sixHoursAgoMs = Date.now() - 6 * 60 * 60 * 1000;
  const matchedLast6h = matching.filter((row) => {
    const paidMs = paidAtMs(row);
    return paidMs !== null && paidMs >= sixHoursAgoMs;
  }).length;

  // Existing transaction rows for everything scanned, plus references
  // already recorded as no-enrolment/resolved, decide what is skipped.
  // Open unmatched references stay in: this run retries their matching.
  const existing: BackfillExistingRow[] = [];
  const skipReferences = new Set<string>();
  const scannedRefs = inWindow.map((row) => String(row.reference));
  for (let i = 0; i < scannedRefs.length; i += 200) {
    const chunk = scannedRefs.slice(i, i + 200);
    const { data: rows } = await admin
      .from("transactions")
      .select("reference, status, paystack_data")
      .in("reference", chunk);
    existing.push(...((rows ?? []) as BackfillExistingRow[]));
    // Table added in migration 0078; not in the generated Database types yet.
    const { data: unmatchedRows } = await (admin as { from: (table: string) => any })
      .from("unmatched_paystack_payments")
      .select("reference, status")
      .in("reference", chunk)
      .in("status", ["no_enrolment", "resolved"]);
    for (const row of unmatchedRows ?? []) skipReferences.add(row.reference);
  }
  const candidates = selectBackfillCandidates(inWindow, existing, skipReferences, limit);

  const results: Array<Record<string, unknown>> = [];
  for (const row of candidates) {
    const reference = String(row.reference);
    const override: VerifiedTransaction = {
      reference,
      status: "success",
      amount: row.amount as number,
      currency: String(row.currency ?? "NGN"),
      metadata: (row.metadata as Record<string, string>) ?? {},
      customer: row.customer,
      page: row.page ?? null,
      plan: row.plan ?? null,
    };
    const fulfilled = await refulfillPaystackExternalByReference(reference, {
      verifiedOverride: override,
      forceEmail: params?.forceEmail === true,
    });
    results.push({
      reference,
      email: row.customer?.email ?? null,
      paid_at: row.paid_at ?? null,
      ...fulfilled,
    });
  }

  return {
    ok: true as const,
    scanned: json.data.length,
    matchedAmount: matching.length,
    matchedLast6h,
    unmatchedRecorded: results.filter((row) => row.unmatched === true).length,
    alertOnly: results.filter((row) => row.alertOnly === true).length,
    windowStart: sinceMs !== null ? new Date(sinceMs).toISOString() : null,
    results,
  };
}

const PURCHASE_OWED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const HELD_STATUSES = ["awaiting_course_publish", "payment_verified", "fulfillment_failed"];

/**
 * Fulfil verified payments that were recorded but not completed: Draft-course payments
 * (awaiting_course_publish) and interrupted runs. Each payment is re-verified with Paystack,
 * must still match the product price, and is claimed atomically before any side effect.
 * Payments whose course is still Draft stay recorded. Unattributed payments are skipped.
 */
export async function reconcileHeldExternalPayments(params?: {
  limit?: number;
  admin?: Parameters<typeof fulfillPaystackExternalCharge>[0]["admin"];
  reconcile?: typeof refulfillPaystackExternalByReference;
}) {
  const admin = params?.admin ?? (await createAdminClientAsync());
  const reconcile = params?.reconcile ?? refulfillPaystackExternalByReference;
  const limit = Math.min(Math.max(params?.limit ?? 10, 1), 50);

  const { data: rows, error } = await admin
    .from("transactions")
    .select("reference, status, course_id, paystack_data, updated_at")
    .eq("status", "pending")
    .in("paystack_data->>fulfillment_status", HELD_STATUSES)
    .order("created_at", { ascending: true })
    .limit(limit * 3);
  if (error) return { ok: false as const, error: error.message, status: 500 };

  const results: Array<Record<string, unknown>> = [];
  let stillDraft = 0;
  let unattributed = 0;
  let lookupFailed = 0;
  for (const row of rows ?? []) {
    if (results.length >= limit) break;
    const meta = readExternalPaystackData(row.paystack_data);
    const product = meta ? resolveExternalProductByKey(meta.product_key) : null;
    if (!meta || !product) {
      unattributed += 1;
      continue;
    }
    const courseLookup = await admin
      .from("courses")
      .select("visibility")
      .eq("id", row.course_id ?? configuredExternalCourseId(product))
      .maybeSingle();
    if (courseLookup.error) {
      // A failed query is not a Draft course. Log the real error and retry next run.
      lookupFailed += 1;
      secureLog("error", "paystack/reconcile", "course_lookup_failed", {
        reference: row.reference,
        courseId: row.course_id ?? configuredExternalCourseId(product),
        error: courseLookup.error.message,
        code: courseLookup.error.code ?? null,
        details: courseLookup.error.details ?? null,
      });
      continue;
    }
    const course = courseLookup.data;
    if (course?.visibility !== "published") {
      stillDraft += 1;
      continue;
    }
    const outcome = await reconcile(row.reference, {
      attributedProductKey: product.key,
      trackPurchase: true,
    });
    results.push({ reference: row.reference, ...outcome });
  }

  // Paid and enrolled through a recovery run that skipped the Meta Purchase. Send it once.
  // Only recent payments, so old sales are never replayed into Meta.
  const owedSince = new Date(Date.now() - PURCHASE_OWED_WINDOW_MS).toISOString();
  const owed = await admin
    .from("transactions")
    .select("reference, paystack_data")
    .eq("status", "success")
    .is("paystack_data->>purchase_tracking_sent_at", null)
    .not("paystack_data->>access_email_sent_at", "is", null)
    .gte("created_at", owedSince)
    .order("created_at", { ascending: true })
    .limit(limit);
  let purchaseSent = 0;
  if (owed.error) {
    secureLog("error", "paystack/reconcile", "owed_purchase_query_failed", { error: owed.error.message });
  }
  for (const row of owed.data ?? []) {
    const meta = readExternalPaystackData(row.paystack_data);
    const product = meta ? resolveExternalProductByKey(meta.product_key) : null;
    if (!meta || !product) continue;
    const outcome = await reconcile(row.reference, {
      attributedProductKey: product.key,
      trackPurchase: true,
    });
    if (outcome.ok === true) purchaseSent += 1;
  }

  // Retry open unmatched payments: re-verify with Paystack and re-run
  // identification, so a catalog/page fix enrols the buyer without an
  // operator. Still-unmatched payments are re-recorded (retry count up,
  // owner re-alerted at most once per 24h). No-enrolment sales are never
  // enrolled here; they only re-alert on the same 24h cadence.
  let unmatchedRetried = 0;
  let unmatchedResolved = 0;
  let noEnrolmentAlerts = 0;
  const openUnmatched = await listOpenUnmatchedPaystackPayments(admin, limit);
  for (const row of openUnmatched) {
    try {
      if (row.status === "no_enrolment") {
        const recorded = await recordUnmatchedPaystackPayment(admin, {
          reference: row.reference,
          status: "no_enrolment",
          reason: "alert_only_product",
          productKey: row.product_key,
          amountKobo: Number(row.amount_kobo),
          currency: row.currency,
          customerEmail: row.customer_email,
          pageSlug: row.page_slug,
          pageName: row.page_name,
        });
        if (recorded.alerted) noEnrolmentAlerts += 1;
        continue;
      }
      unmatchedRetried += 1;
      const outcome = await reconcile(row.reference, { trackPurchase: true });
      if (outcome.ok === true) {
        unmatchedResolved += 1;
        await resolveUnmatchedPaystackPayment(admin, row.reference);
      }
    } catch (err) {
      secureLog("error", "paystack/reconcile", "unmatched_retry_failed", {
        reference: row.reference,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  secureLog("info", "paystack/reconcile", "done", {
    fulfilled: results.filter((r) => r.ok === true).length,
    failed: results.filter((r) => r.ok !== true).length,
    stillDraft,
    unattributed,
    lookupFailed,
    purchaseOwedChecked: (owed.data ?? []).length,
    purchaseOwedOk: purchaseSent,
    unmatchedRetried,
    unmatchedResolved,
    noEnrolmentAlerts,
  });
  return {
    ok: true as const,
    results,
    stillDraft,
    unattributed,
    lookupFailed,
    unmatchedRetried,
    unmatchedResolved,
    noEnrolmentAlerts,
  };
}
