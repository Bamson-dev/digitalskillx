import "server-only";
import { buildPurchaseEmailDeps } from "./server";
import { DELIVERY_CONFIRM_WINDOW_MS, HELD_FULFILLMENT_STATUSES, type DeliveryRow } from "./engine";

export const PAGE_SIZE = 25;

export const DELIVERY_FILTERS = [
  "delivered",
  "pending",
  "failed",
  "delayed",
  "bounced",
  "suppressed",
  "awaiting_retry",
] as const;
export type DeliveryFilter = (typeof DELIVERY_FILTERS)[number];

export type PurchaseEmailFilters = {
  status?: string;
  q?: string;
  page?: number;
};

export type PurchaseEmailRow = DeliveryRow & {
  courseTitle: string | null;
  paymentStatus: string | null;
  /** Gateway of the underlying transaction: "paystack" | "bachs". */
  paymentProvider: string;
  enrolled: boolean | null;
};

function safeSearch(q: string) {
  return q.replace(/[^\p{L}\p{N}@._+\- ]/gu, "").trim().slice(0, 80);
}

function applyStatusFilter(query: any, status?: string) {
  if (!status || !(DELIVERY_FILTERS as readonly string[]).includes(status)) return query;
  if (status === "pending") return query.in("status", ["pending", "accepted"]);
  if (status === "awaiting_retry") return query.eq("status", "failed").not("next_retry_at", "is", null);
  return query.eq("status", status);
}

export async function listPurchaseEmailDeliveries(f: PurchaseEmailFilters) {
  const { db } = await buildPurchaseEmailDeps();
  const page = Math.max(1, f.page ?? 1);
  let query = db.from("purchase_email_deliveries").select("*", { count: "exact" });
  query = applyStatusFilter(query, f.status);
  const term = f.q ? safeSearch(f.q) : "";
  if (term) {
    query = query.or(`recipient.ilike.%${term}%,transaction_reference.ilike.%${term}%`);
  }
  const { data, count, error } = await query
    .order("updated_at", { ascending: false })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  const rows = (data ?? []) as DeliveryRow[];

  // Enrich with payment status, course title and enrolment status.
  const references = [...new Set(rows.map((r) => r.transaction_reference))];
  const courseIds = [...new Set(rows.map((r) => r.course_id).filter(Boolean))] as string[];
  const txByRef = new Map<string, { status: string; provider: string }>();
  const titleByCourse = new Map<string, string>();
  const enrolledKeys = new Set<string>();
  if (references.length) {
    const { data: txs } = await db.from("transactions").select("reference, status, provider").in("reference", references);
    for (const tx of txs ?? [])
      txByRef.set(tx.reference, { status: tx.status, provider: tx.provider ?? "paystack" });
  }
  if (courseIds.length) {
    const { data: courses } = await db.from("courses").select("id, title").in("id", courseIds);
    for (const c of courses ?? []) titleByCourse.set(c.id, c.title);
  }
  const enrolmentPairs = rows.filter((r) => r.student_id && r.course_id);
  if (enrolmentPairs.length) {
    const studentIds = [...new Set(enrolmentPairs.map((r) => r.student_id))] as string[];
    const { data: enrolments } = await db
      .from("enrollments")
      .select("student_id, course_id")
      .in("student_id", studentIds);
    for (const e of enrolments ?? []) enrolledKeys.add(`${e.student_id}:${e.course_id}`);
  }

  const enriched: PurchaseEmailRow[] = rows.map((r) => ({
    ...r,
    courseTitle: r.course_id ? (titleByCourse.get(r.course_id) ?? null) : null,
    paymentStatus: txByRef.get(r.transaction_reference)?.status ?? null,
    paymentProvider:
      txByRef.get(r.transaction_reference)?.provider ?? r.payment_provider ?? "paystack",
    enrolled:
      r.student_id && r.course_id ? enrolledKeys.has(`${r.student_id}:${r.course_id}`) : null,
  }));
  return { rows: enriched, total: count ?? 0, page, error: error?.message ?? null };
}

export type PurchaseEmailOverview = {
  purchases: number;
  submitted: number;
  delivered: number;
  awaitingConfirmation: number;
  failed: number;
  retries: number;
  bounced: number;
  suppressed: number;
  missingAccess: number;
  interventionNeeded: number;
  heldPayments: number;
  undeliveredBeyondWindow: number;
};

export async function purchaseEmailOverview(): Promise<PurchaseEmailOverview> {
  const { db } = await buildPurchaseEmailDeps();
  const empty: PurchaseEmailOverview = {
    purchases: 0,
    submitted: 0,
    delivered: 0,
    awaitingConfirmation: 0,
    failed: 0,
    retries: 0,
    bounced: 0,
    suppressed: 0,
    missingAccess: 0,
    interventionNeeded: 0,
    heldPayments: 0,
    undeliveredBeyondWindow: 0,
  };
  try {
    const [{ count: purchases }, { data: deliveries }, { count: heldCount }, { count: heldBachsCount }] =
      await Promise.all([
        db
          .from("transactions")
          .select("id", { count: "exact", head: true })
          .eq("status", "success")
          .not("course_id", "is", null),
        db
          .from("purchase_email_deliveries")
          .select("status, attempt_count, flagged_for_intervention, created_at")
          .limit(10000),
        db
          .from("transactions")
          .select("id", { count: "exact", head: true })
          .eq("status", "pending")
          .in("paystack_data->>fulfillment_status", [...HELD_FULFILLMENT_STATUSES]),
        // Held state for Bachs lives in the generic provider_data column.
        db
          .from("transactions")
          .select("id", { count: "exact", head: true })
          .eq("status", "pending")
          .eq("provider", "bachs")
          .in("provider_data->>fulfillment_status", [...HELD_FULFILLMENT_STATUSES]),
      ]);
    const rows = (deliveries ?? []) as Array<{
      status: string;
      attempt_count: number;
      flagged_for_intervention: boolean;
      created_at: string;
    }>;
    const by = (s: string) => rows.filter((r) => r.status === s).length;
    const windowStart = Date.now() - DELIVERY_CONFIRM_WINDOW_MS;
    const overview: PurchaseEmailOverview = {
      ...empty,
      purchases: purchases ?? 0,
      submitted: rows.filter((r) => r.attempt_count > 0).length,
      delivered: by("delivered"),
      awaitingConfirmation: by("accepted") + by("delayed"),
      failed: by("failed"),
      retries: rows.reduce((sum, r) => sum + Math.max(0, (r.attempt_count ?? 0) - 1), 0),
      bounced: by("bounced"),
      suppressed: by("suppressed"),
      interventionNeeded: rows.filter((r) => r.flagged_for_intervention).length,
      heldPayments: (heldCount ?? 0) + (heldBachsCount ?? 0),
      undeliveredBeyondWindow: rows.filter(
        (r) =>
          ["accepted", "delayed", "failed"].includes(r.status) &&
          new Date(r.created_at).getTime() < windowStart,
      ).length,
    };

    // Missing access: verified successful course purchases with no enrolment.
    const { data: txs } = await db
      .from("transactions")
      .select("student_id, course_id")
      .eq("status", "success")
      .not("course_id", "is", null)
      .not("student_id", "is", null)
      .limit(5000);
    const pairs = (txs ?? []) as Array<{ student_id: string; course_id: string }>;
    if (pairs.length) {
      const studentIds = [...new Set(pairs.map((p) => p.student_id))];
      const { data: enrolments } = await db
        .from("enrollments")
        .select("student_id, course_id")
        .in("student_id", studentIds)
        .limit(10000);
      const owned = new Set((enrolments ?? []).map((e: any) => `${e.student_id}:${e.course_id}`));
      overview.missingAccess = pairs.filter((p) => !owned.has(`${p.student_id}:${p.course_id}`)).length;
    }
    return overview;
  } catch {
    return empty;
  }
}
