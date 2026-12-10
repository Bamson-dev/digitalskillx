/**
 * Purchase email delivery monitoring engine.
 *
 * Framework-free with injected side effects (same pattern as
 * lib/payment-recovery/engine.ts), so the exact production logic runs in the
 * offline certification tests.
 *
 * Why this exists (2026-12-01 incident): purchase emails recorded only Resend
 * ACCEPTANCE. Message ids were discarded and no delivery, bounce or
 * suppression outcome was ever stored, so a buyer whose access email was
 * suppressed never received the only copy of their generated account password
 * and was locked out invisibly — while every dashboard showed "email sent".
 *
 * Rules enforced here:
 *  - One logical record per (transaction_reference, email_type); retries are
 *    attempts on that record, never new records or duplicate sends.
 *  - "accepted" (Resend took the send) is never treated as "delivered".
 *    Only a provider webhook event or a provider API status read may mark a
 *    record delivered.
 *  - Submission failures retry with pacing + exponential backoff under an
 *    optimistic-concurrency claim, so concurrent workers cannot send twice.
 *  - A merely delayed email is monitored, never resent. A resend is allowed
 *    only after the provider confirms non-delivery/failure.
 *  - Bounced/suppressed recipients are never auto-resent; they are flagged
 *    for intervention and the student's enrolment is never touched.
 */

export type Db = { from(table: string): any };

/**
 * Email types tracked by this layer. The two purchase types key their logical
 * record by the Paystack transaction reference. `course_completion_certificate`
 * (added for the 2026-12-01 certificate repair) keys its record by the stable
 * convention `cert:<certificate_id>` in the same transaction_reference column —
 * no transaction row exists for a certificate; the column simply holds the
 * logical record's stable key.
 */
export type PurchaseEmailType =
  | "paystack_course_access"
  | "bachs_course_access"
  | "payment_receipt"
  | "course_completion_certificate";

export type DeliveryStatus =
  | "pending"
  | "accepted"
  | "delivered"
  | "delayed"
  | "bounced"
  | "suppressed"
  | "failed";

export type DeliveryRow = {
  id: string;
  transaction_reference: string;
  email_type: PurchaseEmailType;
  /** Payment gateway of the underlying transaction (migration 0064). */
  payment_provider: string;
  recipient: string;
  course_id: string | null;
  student_id: string | null;
  status: DeliveryStatus;
  provider_message_id: string | null;
  attempt_count: number;
  last_error: string | null;
  last_attempt_at: string | null;
  next_retry_at: string | null;
  delivered_at: string | null;
  flagged_for_intervention: boolean;
  recovered_to: string | null;
  recovered_at: string | null;
  created_at: string;
  updated_at: string;
};

export type TxRow = {
  reference: string;
  status: string;
  amount: number;
  currency: string;
  student_id: string | null;
  course_id: string | null;
  paystack_data: Record<string, unknown> | null;
  provider?: string | null;
  provider_data?: Record<string, unknown> | null;
  receipt_email_sent_at: string | null;
  created_at: string;
};

export type RenderedEmail = {
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
  attachments?: Array<{ filename: string; content: Buffer; contentType?: string }>;
};

export type ResendStatusRead = { lastEvent: string; detail?: string | null };

export type PurchaseEmailDeps = {
  now: () => number;
  /** Send through the existing Resend path. messageId present = accepted by Resend. */
  sendEmail: (params: {
    to: string;
    subject: string;
    html: string;
    idempotencyKey: string;
    replyTo?: string;
    attachments?: Array<{ filename: string; content: Buffer; contentType?: string }>;
  }) => Promise<{ messageId?: string; error?: string; skipped?: boolean }>;
  /** Re-render the course access email for an existing purchase (account-setup
   * variant: links + forgot-password, never a stored password). */
  renderAccessEmail: (tx: TxRow) => Promise<RenderedEmail | null>;
  /** Re-render the payment receipt email for an existing purchase. */
  renderReceiptEmail: (tx: TxRow) => Promise<RenderedEmail | null>;
  /** Server-side Paystack verify. Null = verification unavailable (never guess). */
  verifyPaystack: (
    reference: string,
  ) => Promise<{ status: string; amount?: number; currency?: string } | null>;
  /** Repair a missing enrolment ONLY through the existing verified fulfilment
   * paths (they re-verify with Paystack before enrolling). */
  repairEnrolment: (tx: TxRow) => Promise<{ ok: boolean; error?: string }>;
  /** Re-run the existing external fulfilment for a held row. It re-verifies and
   * fulfils only on conclusive product evidence; otherwise the row stays held. */
  refulfilHeld: (tx: TxRow) => Promise<{ ok: boolean; error?: string }>;
  /** Read an email's current status from the Resend API by message id. */
  getResendEmailStatus: (messageId: string) => Promise<ResendStatusRead | null>;
  /** Move the student's login identity (auth account + profile) to a new
   * email address. Only the server deps implement this; recovery refuses to
   * run without it. Never touches payment or enrolment records. */
  updateAccountEmail?: (
    studentId: string,
    newEmail: string,
  ) => Promise<{ ok: true } | { ok: false; error: "email_in_use" | "account_update_failed" }>;
  sleep: (ms: number) => Promise<void>;
  audit: (entry: {
    action: string;
    targetId?: string | null;
    metadata?: Record<string, unknown>;
  }) => Promise<void>;
};

/** Backoff after failed attempt 1..5: 5m, 15m, 1h, 4h, 12h. */
export const RETRY_BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000, 4 * 60 * 60_000, 12 * 60 * 60_000];
/** Total send attempts per logical email before it is flagged for intervention. */
export const MAX_SEND_ATTEMPTS = 6;
/** Accepted emails with no delivery event after this window get resolved via the provider API. */
export const DELIVERY_CONFIRM_WINDOW_MS = 24 * 60 * 60_000;
/** A claimed send is considered abandoned after this long (crash safety). */
export const SEND_CLAIM_LEASE_MS = 10 * 60_000;
/** Sequential pacing between worker sends (~150ms, same as the announcement fix). */
export const SEND_PACE_MS = 150;

export const HELD_FULFILLMENT_STATUSES = [
  "attribution_required",
  "awaiting_course_publish",
  "payment_verified",
  "fulfillment_failed",
] as const;

const TERMINAL_STATUSES: ReadonlySet<DeliveryStatus> = new Set(["delivered", "bounced", "suppressed"]);

function iso(ms: number) {
  return new Date(ms).toISOString();
}

export function retryBackoffMs(failedAttemptNo: number) {
  const idx = Math.min(Math.max(failedAttemptNo - 1, 0), RETRY_BACKOFF_MS.length - 1);
  return RETRY_BACKOFF_MS[idx];
}

function isDuplicateError(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  return error.code === "23505" || /duplicate|unique/i.test(error.message ?? "");
}

function externalMeta(tx: TxRow) {
  const raw = tx.provider_data ?? tx.paystack_data;
  const data = raw && typeof raw === "object" ? raw : {};
  return data as Record<string, unknown>;
}

/** Access-email logical type for a transaction's provider. */
export function accessEmailTypeFor(tx: Pick<TxRow, "provider">) {
  return tx.provider === "bachs"
    ? ("bachs_course_access" as const)
    : ("paystack_course_access" as const);
}

export function isExternalPurchase(tx: TxRow) {
  const meta = externalMeta(tx);
  return typeof meta.source === "string" && meta.source.length > 0;
}

/* ------------------------------------------------------------------------ */
/* Logical records                                                           */
/* ------------------------------------------------------------------------ */

export async function loadDelivery(
  db: Db,
  transactionReference: string,
  emailType: PurchaseEmailType,
): Promise<DeliveryRow | null> {
  const { data } = await db
    .from("purchase_email_deliveries")
    .select("*")
    .eq("transaction_reference", transactionReference)
    .eq("email_type", emailType)
    .maybeSingle();
  return (data as DeliveryRow | null) ?? null;
}

async function loadDeliveryById(db: Db, id: string): Promise<DeliveryRow | null> {
  const { data } = await db.from("purchase_email_deliveries").select("*").eq("id", id).maybeSingle();
  return (data as DeliveryRow | null) ?? null;
}

/** Get the logical record for a purchase email, creating it exactly once. */
export async function ensurePurchaseEmailRecord(
  db: Db,
  deps: PurchaseEmailDeps,
  params: {
    transactionReference: string;
    emailType: PurchaseEmailType;
    recipient: string;
    courseId?: string | null;
    studentId?: string | null;
  },
): Promise<DeliveryRow> {
  const existing = await loadDelivery(db, params.transactionReference, params.emailType);
  if (existing) {
    const patch: Record<string, unknown> = {};
    if (!existing.course_id && params.courseId) patch.course_id = params.courseId;
    if (!existing.student_id && params.studentId) patch.student_id = params.studentId;
    if (Object.keys(patch).length > 0) {
      patch.updated_at = iso(deps.now());
      await db.from("purchase_email_deliveries").update(patch).eq("id", existing.id);
      return { ...existing, ...patch } as DeliveryRow;
    }
    return existing;
  }

  // Stamp the payment provider from the transaction itself (migration 0064)
  // so the admin monitor can distinguish Paystack from Bachs purchases.
  // Certificate records (cert:<id> keys) have no transaction and stay
  // 'paystack' by default column value — the provider is meaningless there.
  let paymentProvider = "paystack";
  try {
    const { data: txRow } = await db
      .from("transactions")
      .select("provider")
      .eq("reference", params.transactionReference)
      .maybeSingle();
    if (txRow?.provider === "bachs") paymentProvider = "bachs";
  } catch {
    // Pre-0064 or lookup failure: default applies.
  }

  const now = iso(deps.now());
  const { data, error } = await db
    .from("purchase_email_deliveries")
    .insert({
      transaction_reference: params.transactionReference,
      email_type: params.emailType,
      payment_provider: paymentProvider,
      recipient: params.recipient.trim().toLowerCase(),
      course_id: params.courseId ?? null,
      student_id: params.studentId ?? null,
      status: "pending",
      created_at: now,
      updated_at: now,
    })
    .select("*");
  if (!error && data?.[0]) return data[0] as DeliveryRow;
  if (isDuplicateError(error)) {
    // A concurrent creator won the unique constraint — use their row.
    const raced = await loadDelivery(db, params.transactionReference, params.emailType);
    if (raced) return raced;
  }
  throw new Error(error?.message ?? "Could not create purchase email delivery record.");
}

/* ------------------------------------------------------------------------ */
/* Tracked send (initial sends, retries, manual resends all pass through here) */
/* ------------------------------------------------------------------------ */

export type TrackedSendResult = {
  sent: boolean;
  reason?:
    | "already_delivered"
    | "suppressed"
    | "bounced"
    | "claim_lost"
    | "render_failed"
    | "send_failed";
  messageId?: string;
  error?: string;
  delivery: DeliveryRow;
};

/**
 * Claim the logical record for one send attempt. The claim is an optimistic
 * update on (id, updated_at): exactly one concurrent caller can win it, and
 * the claim also pushes next_retry_at out by the lease so other workers skip
 * the row while a send is in flight.
 */
async function claimForSend(
  db: Db,
  deps: PurchaseEmailDeps,
  row: DeliveryRow,
  opts: { allowAccepted?: boolean } = {},
): Promise<boolean> {
  const claimable: DeliveryStatus[] = ["pending", "failed", "bounced", "delayed"];
  if (opts.allowAccepted) claimable.push("accepted");
  if (!claimable.includes(row.status)) return false;
  const now = deps.now();
  const { data } = await db
    .from("purchase_email_deliveries")
    .update({
      last_attempt_at: iso(now),
      next_retry_at: iso(now + SEND_CLAIM_LEASE_MS),
      updated_at: iso(now),
    })
    .eq("id", row.id)
    .eq("updated_at", row.updated_at)
    .select("id");
  return Array.isArray(data) && data.length > 0;
}

async function attemptSend(
  db: Db,
  deps: PurchaseEmailDeps,
  row: DeliveryRow,
  rendered: RenderedEmail,
  opts: { allowAccepted?: boolean } = {},
): Promise<TrackedSendResult> {
  if (row.status === "delivered") return { sent: false, reason: "already_delivered", delivery: row };
  if (row.status === "suppressed") return { sent: false, reason: "suppressed", delivery: row };

  const claimed = await claimForSend(db, deps, row, opts);
  if (!claimed) return { sent: false, reason: "claim_lost", delivery: row };

  const attemptNo = row.attempt_count + 1;
  let result: { messageId?: string; error?: string; skipped?: boolean };
  try {
    result = await deps.sendEmail({
      to: rendered.to,
      subject: rendered.subject,
      html: rendered.html,
      idempotencyKey: `${row.id}:${attemptNo}`,
      replyTo: rendered.replyTo,
      attachments: rendered.attachments,
    });
  } catch (err) {
    // A throwing transport is a submission failure like any other: record it
    // and schedule the retry instead of stranding the claim.
    result = { error: err instanceof Error ? err.message : String(err) };
  }
  const now = deps.now();
  const nowIso = iso(now);

  if (result.messageId) {
    await db.from("purchase_email_attempts").insert({
      delivery_id: row.id,
      attempt_no: attemptNo,
      outcome: "accepted",
      provider_message_id: result.messageId,
      error: null,
      created_at: nowIso,
    });
    const patch = {
      status: "accepted" as DeliveryStatus,
      provider_message_id: result.messageId,
      attempt_count: attemptNo,
      last_attempt_at: nowIso,
      next_retry_at: null,
      last_error: null,
      updated_at: nowIso,
    };
    await db.from("purchase_email_deliveries").update(patch).eq("id", row.id);
    return { sent: true, messageId: result.messageId, delivery: { ...row, ...patch } };
  }

  const errorMessage = (result.error ?? "Email send failed.").slice(0, 500);
  const exhausted = attemptNo >= MAX_SEND_ATTEMPTS;
  await db.from("purchase_email_attempts").insert({
    delivery_id: row.id,
    attempt_no: attemptNo,
    outcome: result.skipped ? "skipped" : "failed",
    provider_message_id: null,
    error: errorMessage,
    created_at: nowIso,
  });
  const patch = {
    status: "failed" as DeliveryStatus,
    attempt_count: attemptNo,
    last_attempt_at: nowIso,
    last_error: errorMessage,
    next_retry_at: exhausted ? null : iso(now + retryBackoffMs(attemptNo)),
    flagged_for_intervention: row.flagged_for_intervention || exhausted,
    updated_at: nowIso,
  };
  await db.from("purchase_email_deliveries").update(patch).eq("id", row.id);
  return { sent: false, reason: "send_failed", error: errorMessage, delivery: { ...row, ...patch } };
}

/**
 * The send-path entry point used by the purchase email triggers. Ensures the
 * logical record exists BEFORE sending, records the attempt, stores the
 * Resend message id on acceptance, and schedules a retry on failure. A record
 * that is already delivered/suppressed is never sent again.
 */
export async function sendPurchaseEmailTracked(
  db: Db,
  deps: PurchaseEmailDeps,
  params: {
    transactionReference: string;
    emailType: PurchaseEmailType;
    recipient: string;
    courseId?: string | null;
    studentId?: string | null;
    preRendered?: RenderedEmail;
  },
): Promise<TrackedSendResult> {
  const row = await ensurePurchaseEmailRecord(db, deps, params);
  if (row.status === "delivered") return { sent: false, reason: "already_delivered", delivery: row };
  if (row.status === "suppressed") return { sent: false, reason: "suppressed", delivery: row };
  if (row.status === "bounced") return { sent: false, reason: "bounced", delivery: row };

  let rendered = params.preRendered;
  if (!rendered) {
    // Certificate emails have no transaction to re-render from; their senders
    // always pass a pre-rendered email (with the PDF attachment).
    if (params.emailType === "course_completion_certificate") {
      return {
        sent: false,
        reason: "render_failed",
        error: "Certificate emails must be sent pre-rendered.",
        delivery: row,
      };
    }
    const tx = await loadTransaction(db, params.transactionReference);
    if (!tx) return { sent: false, reason: "render_failed", error: "Transaction not found.", delivery: row };
    rendered = (await (params.emailType === "paystack_course_access" || params.emailType === "bachs_course_access"
      ? deps.renderAccessEmail(tx)
      : deps.renderReceiptEmail(tx))) ?? undefined;
    if (!rendered) return { sent: false, reason: "render_failed", error: "Could not render purchase email.", delivery: row };
  }
  return attemptSend(db, deps, row, rendered);
}

async function loadTransaction(db: Db, reference: string): Promise<TxRow | null> {
  const { data } = await db
    .from("transactions")
    .select("reference, status, amount, currency, student_id, course_id, paystack_data, provider, provider_data, receipt_email_sent_at, created_at")
    .eq("reference", reference)
    .maybeSingle();
  return (data as TxRow | null) ?? null;
}

/* ------------------------------------------------------------------------ */
/* Resend webhook delivery events                                            */
/* ------------------------------------------------------------------------ */

export type ResendEmailEvent = {
  type: string;
  created_at?: string;
  data?: {
    email_id?: string;
    bounce?: { type?: string; message?: string };
  };
};

const EVENT_STATUS: Record<string, DeliveryStatus | "complaint" | "provider_failed" | "sent"> = {
  "email.sent": "sent",
  "email.delivered": "delivered",
  "email.delivery_delayed": "delayed",
  "email.bounced": "bounced",
  "email.suppressed": "suppressed",
  "email.complained": "complaint",
  "email.failed": "provider_failed",
};

/**
 * Apply a Resend delivery event to the matching logical record (matched by
 * provider message id). Idempotent: duplicate events re-apply the same patch,
 * and terminal statuses are sticky so a late duplicate can never regress a
 * delivered/bounced/suppressed record.
 */
export async function applyResendDeliveryEvent(
  db: Db,
  deps: PurchaseEmailDeps,
  evt: ResendEmailEvent,
): Promise<{ handled: boolean; status?: DeliveryStatus; ignored?: boolean }> {
  const mapped = EVENT_STATUS[evt.type];
  const messageId = evt.data?.email_id;
  if (!mapped || !messageId) return { handled: false };

  const { data } = await db
    .from("purchase_email_deliveries")
    .select("*")
    .eq("provider_message_id", messageId)
    .maybeSingle();
  const row = data as DeliveryRow | null;
  if (!row) return { handled: false };

  const now = iso(deps.now());
  const eventAt = evt.created_at ?? now;
  const patch: Record<string, unknown> = { updated_at: now };

  if (mapped === "sent") {
    if (row.status === "pending") patch.status = "accepted";
  } else if (mapped === "delivered") {
    if (row.status === "bounced" || row.status === "suppressed") return { handled: true, ignored: true };
    patch.status = "delivered";
    patch.delivered_at = eventAt;
    patch.last_error = null;
    patch.next_retry_at = null;
  } else if (mapped === "delayed") {
    if (TERMINAL_STATUSES.has(row.status)) return { handled: true, ignored: true };
    patch.status = "delayed";
  } else if (mapped === "bounced") {
    if (row.status === "delivered" || row.status === "suppressed") return { handled: true, ignored: true };
    const bounceType = evt.data?.bounce?.type ?? "";
    patch.status = "bounced";
    patch.last_error = (evt.data?.bounce?.message ?? evt.data?.bounce?.type ?? "Email bounced.").slice(0, 500);
    patch.next_retry_at = null;
    // Permanent bounces need a human; transient ones are still never auto-resent.
    if (!/transient|temporary|soft/i.test(bounceType)) patch.flagged_for_intervention = true;
  } else if (mapped === "suppressed") {
    if (row.status === "delivered") return { handled: true, ignored: true };
    patch.status = "suppressed";
    patch.last_error = "Recipient suppressed by email provider.";
    patch.next_retry_at = null;
    patch.flagged_for_intervention = true;
  } else if (mapped === "complaint") {
    patch.flagged_for_intervention = true;
    patch.last_error = "Recipient reported the email as spam.";
  } else if (mapped === "provider_failed") {
    if (TERMINAL_STATUSES.has(row.status)) return { handled: true, ignored: true };
    patch.status = "failed";
    patch.last_error = "Email provider reported a delivery failure.";
    patch.next_retry_at = iso(deps.now() + retryBackoffMs(Math.max(row.attempt_count, 1)));
  }

  await db.from("purchase_email_deliveries").update(patch).eq("id", row.id);
  return { handled: true, status: (patch.status as DeliveryStatus | undefined) ?? row.status };
}

/* ------------------------------------------------------------------------ */
/* Delayed-delivery resolution via the provider API                          */
/* ------------------------------------------------------------------------ */

/** Apply a provider API status read to a record. Returns the outcome. */
export async function applyProviderStatusRead(
  db: Db,
  deps: PurchaseEmailDeps,
  row: DeliveryRow,
  read: ResendStatusRead,
): Promise<"delivered" | "bounced" | "suppressed" | "failed" | "still_pending" | "flagged"> {
  const now = iso(deps.now());
  const event = String(read.lastEvent ?? "").toLowerCase();
  if (event === "delivered") {
    await db
      .from("purchase_email_deliveries")
      .update({ status: "delivered", delivered_at: now, last_error: null, next_retry_at: null, updated_at: now })
      .eq("id", row.id);
    return "delivered";
  }
  if (event === "bounced") {
    await db
      .from("purchase_email_deliveries")
      .update({
        status: "bounced",
        last_error: (read.detail ?? "Email bounced.").slice(0, 500),
        next_retry_at: null,
        flagged_for_intervention: true,
        updated_at: now,
      })
      .eq("id", row.id);
    return "bounced";
  }
  if (event === "suppressed") {
    await db
      .from("purchase_email_deliveries")
      .update({
        status: "suppressed",
        last_error: "Recipient suppressed by email provider.",
        next_retry_at: null,
        flagged_for_intervention: true,
        updated_at: now,
      })
      .eq("id", row.id);
    return "suppressed";
  }
  if (event === "complained") {
    await db
      .from("purchase_email_deliveries")
      .update({ flagged_for_intervention: true, last_error: "Recipient reported the email as spam.", updated_at: now })
      .eq("id", row.id);
    return "flagged";
  }
  if (event === "not_found" || event === "failed") {
    // The provider has no deliverable message: a resend is now safe.
    await db
      .from("purchase_email_deliveries")
      .update({
        status: "failed",
        last_error: event === "not_found" ? "Provider has no record of the original message." : "Email provider reported a delivery failure.",
        next_retry_at: now,
        updated_at: now,
      })
      .eq("id", row.id);
    return "failed";
  }
  // "sent" / "delivery_delayed" / anything else: still in transit. Monitor only.
  if (event === "delivery_delayed" && row.status === "accepted") {
    await db.from("purchase_email_deliveries").update({ status: "delayed", updated_at: now }).eq("id", row.id);
  }
  return "still_pending";
}

export async function resolveStaleDeliveries(db: Db, deps: PurchaseEmailDeps, limit = 50) {
  const cutoff = iso(deps.now() - DELIVERY_CONFIRM_WINDOW_MS);
  const { data } = await db
    .from("purchase_email_deliveries")
    .select("*")
    .in("status", ["accepted", "delayed"])
    .not("provider_message_id", "is", null)
    .lt("last_attempt_at", cutoff)
    .order("last_attempt_at", { ascending: true })
    .limit(limit);
  const rows = (data ?? []) as DeliveryRow[];
  let resolved = 0;
  let stillPending = 0;
  for (const row of rows) {
    if (!row.provider_message_id) continue;
    const read = await deps.getResendEmailStatus(row.provider_message_id);
    if (!read) continue; // Provider unreachable: leave the record untouched.
    const outcome = await applyProviderStatusRead(db, deps, row, read);
    if (outcome === "still_pending") stillPending += 1;
    else resolved += 1;
  }
  return { checked: rows.length, resolved, stillPending };
}

/* ------------------------------------------------------------------------ */
/* Retry worker                                                              */
/* ------------------------------------------------------------------------ */

export async function processDueRetries(db: Db, deps: PurchaseEmailDeps, limit = 25) {
  const nowIso = iso(deps.now());
  const { data } = await db
    .from("purchase_email_deliveries")
    .select("*")
    .eq("status", "failed")
    .not("next_retry_at", "is", null)
    .lte("next_retry_at", nowIso)
    .order("next_retry_at", { ascending: true })
    .limit(limit);
  const rows = (data ?? []) as DeliveryRow[];
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let first = true;
  for (const row of rows) {
    if (!first) await deps.sleep(SEND_PACE_MS);
    first = false;
    const tx = await loadTransaction(db, row.transaction_reference);
    if (!tx) {
      skipped += 1;
      continue;
    }
    const rendered = await (row.email_type === "paystack_course_access" || row.email_type === "bachs_course_access"
      ? deps.renderAccessEmail(tx)
      : deps.renderReceiptEmail(tx));
    if (!rendered) {
      skipped += 1;
      continue;
    }
    const fresh = (await loadDeliveryById(db, row.id)) ?? row;
    const result = await attemptSend(db, deps, fresh, rendered);
    if (result.sent) sent += 1;
    else if (result.reason === "claim_lost") skipped += 1;
    else failed += 1;
  }
  return { due: rows.length, sent, failed, skipped };
}

/* ------------------------------------------------------------------------ */
/* Reconciliation                                                            */
/* ------------------------------------------------------------------------ */

export type ReconcileSummary = {
  scanned: number;
  enrolmentsRepaired: number;
  enrolmentRepairFailed: number;
  emailsCreated: number;
  retriesScheduled: number;
  heldCount: number;
  heldFulfilled: number;
  heldStillHeld: number;
};

/**
 * Periodic reconciliation across successful transactions, enrolments and
 * purchase email records:
 *  1. success + no enrolment -> repair through the verified fulfilment path.
 *  2. missing logical email record -> create it and send via the tracked path
 *     (only when the pre-monitoring send markers show no email ever went out).
 *  3. failed record with no retry scheduled -> schedule one (unless flagged).
 *  4. held external payments -> re-verify + refulfil via the existing path,
 *     which fulfils only on conclusive product evidence; the held count is
 *     surfaced for the admin alerts either way.
 */
export async function reconcilePurchaseEmails(
  db: Db,
  deps: PurchaseEmailDeps,
  opts: { scanLimit?: number; heldLimit?: number } = {},
): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = {
    scanned: 0,
    enrolmentsRepaired: 0,
    enrolmentRepairFailed: 0,
    emailsCreated: 0,
    retriesScheduled: 0,
    heldCount: 0,
    heldFulfilled: 0,
    heldStillHeld: 0,
  };
  const nowIso = iso(deps.now());

  const { data: txData } = await db
    .from("transactions")
    .select("reference, status, amount, currency, student_id, course_id, paystack_data, provider, provider_data, receipt_email_sent_at, created_at")
    .eq("status", "success")
    .not("course_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(opts.scanLimit ?? 200);
  const txs = (txData ?? []) as TxRow[];
  summary.scanned = txs.length;

  for (const tx of txs) {
    let enrolled = false;
    if (tx.student_id && tx.course_id) {
      const { data: enrolment } = await db
        .from("enrollments")
        .select("id")
        .eq("student_id", tx.student_id)
        .eq("course_id", tx.course_id)
        .maybeSingle();
      enrolled = Boolean(enrolment);
      if (!enrolled) {
        const repair = await deps.repairEnrolment(tx);
        if (repair.ok) {
          summary.enrolmentsRepaired += 1;
          const { data: after } = await db
            .from("enrollments")
            .select("id")
            .eq("student_id", tx.student_id)
            .eq("course_id", tx.course_id)
            .maybeSingle();
          enrolled = Boolean(after);
        } else {
          summary.enrolmentRepairFailed += 1;
        }
      }
    }

    const { data: records } = await db
      .from("purchase_email_deliveries")
      .select("*")
      .eq("transaction_reference", tx.reference);
    const byType = new Map<string, DeliveryRow>(
      ((records ?? []) as DeliveryRow[]).map((r) => [r.email_type, r]),
    );

    // (3) failed with no retry scheduled and not flagged -> schedule.
    for (const record of byType.values()) {
      if (record.status === "failed" && !record.next_retry_at && !record.flagged_for_intervention) {
        await db
          .from("purchase_email_deliveries")
          .update({ next_retry_at: nowIso, updated_at: nowIso })
          .eq("id", record.id);
        summary.retriesScheduled += 1;
      }
    }

    if (!enrolled || !tx.student_id || !tx.course_id) continue;
    const meta = externalMeta(tx);

    // (2a) external purchases: the access email is the buyer's only credential
    // channel. Create + send when no record exists and no send was recorded.
    if (isExternalPurchase(tx) && !byType.has(accessEmailTypeFor(tx)) && !meta.access_email_sent_at) {
      const { data: profile } = await db
        .from("profiles")
        .select("email")
        .eq("id", tx.student_id)
        .maybeSingle();
      if (profile?.email) {
        const result = await sendPurchaseEmailTracked(db, deps, {
          transactionReference: tx.reference,
          emailType: accessEmailTypeFor(tx),
          recipient: String(profile.email),
          courseId: tx.course_id,
          studentId: tx.student_id,
        });
        if (result.delivery) summary.emailsCreated += 1;
      }
    }

    // (2b) receipt: create + send when no record exists and no receipt was sent.
    if (!byType.has("payment_receipt") && !tx.receipt_email_sent_at) {
      const { data: profile } = await db
        .from("profiles")
        .select("email")
        .eq("id", tx.student_id)
        .maybeSingle();
      if (profile?.email) {
        const result = await sendPurchaseEmailTracked(db, deps, {
          transactionReference: tx.reference,
          emailType: "payment_receipt",
          recipient: String(profile.email),
          courseId: tx.course_id,
          studentId: tx.student_id,
        });
        if (result.delivery) summary.emailsCreated += 1;
      }
    }
  }

  // (4) held external payments. Paystack held rows carry the marker in
  // paystack_data; Bachs held rows in provider_data. Both surface here
  // (admin held list + refulfil attempts) — a held paid buyer is never
  // invisible.
  const heldSelect =
    "reference, status, amount, currency, student_id, course_id, paystack_data, provider, provider_data, receipt_email_sent_at, created_at";
  const { data: heldPaystack } = await db
    .from("transactions")
    .select(heldSelect)
    .eq("status", "pending")
    .in("paystack_data->>fulfillment_status", [...HELD_FULFILLMENT_STATUSES])
    .order("created_at", { ascending: true })
    .limit(opts.heldLimit ?? 25);
  const { data: heldBachs } = await db
    .from("transactions")
    .select(heldSelect)
    .eq("status", "pending")
    .eq("provider", "bachs")
    .in("provider_data->>fulfillment_status", [...HELD_FULFILLMENT_STATUSES])
    .order("created_at", { ascending: true })
    .limit(opts.heldLimit ?? 25);
  const heldByRef = new Map<string, TxRow>();
  for (const row of [...((heldPaystack ?? []) as TxRow[]), ...((heldBachs ?? []) as TxRow[])]) {
    heldByRef.set(row.reference, row);
  }
  const held = [...heldByRef.values()];
  summary.heldCount = held.length;
  for (const tx of held) {
    const result = await deps.refulfilHeld(tx);
    if (result.ok) summary.heldFulfilled += 1;
    else summary.heldStillHeld += 1;
  }

  return summary;
}

/** One monitor cycle: due retries, stale-delivery resolution, reconciliation. */
export async function runPurchaseEmailMonitor(db: Db, deps: PurchaseEmailDeps) {
  const retries = await processDueRetries(db, deps);
  const stale = await resolveStaleDeliveries(db, deps);
  const reconcile = await reconcilePurchaseEmails(db, deps);
  return { retries, stale, reconcile };
}

/* ------------------------------------------------------------------------ */
/* Guarded manual resend (admin action + recovery scripts)                   */
/* ------------------------------------------------------------------------ */

export type ManualResendResult =
  | { ok: true; messageId?: string; delivery: DeliveryRow }
  | {
      ok: false;
      error:
        | "transaction_not_found"
        | "not_a_course_purchase"
        | "verification_unavailable"
        | "payment_not_verified"
        | "amount_mismatch"
        | "enrolment_missing"
        | "already_delivered"
        | "recipient_suppressed"
        | "recipient_bounced"
        | "delivery_in_progress"
        | "delivery_unconfirmed"
        | "claim_lost"
        | "render_failed"
        | "send_failed";
      detail?: string;
    };

/**
 * Resend the course access email for one verified purchase. Guards, in order:
 * payment re-verified with Paystack (status + amount + currency) -> enrolment
 * confirmed -> delivery history checked (delivered and suppressed are refused;
 * an in-flight acceptance is resolved against the provider before any resend)
 * -> send through the tracked path. Audits the outcome. Never creates a
 * payment or an enrolment.
 */
export async function resendPurchaseAccessEmail(
  db: Db,
  deps: PurchaseEmailDeps,
  transactionReference: string,
  opts: { actor: string },
): Promise<ManualResendResult> {
  const reference = transactionReference.trim();
  const finish = async (result: ManualResendResult): Promise<ManualResendResult> => {
    await deps.audit({
      action: "purchase_email_manual_resend",
      targetId: reference || null,
      metadata: {
        actor: opts.actor,
        ok: result.ok,
        error: result.ok ? null : result.error,
      },
    });
    return result;
  };

  const tx = reference ? await loadTransaction(db, reference) : null;
  if (!tx) return finish({ ok: false, error: "transaction_not_found" });
  if (!tx.course_id || !tx.student_id) return finish({ ok: false, error: "not_a_course_purchase" });

  const verified = await deps.verifyPaystack(reference);
  if (!verified) return finish({ ok: false, error: "verification_unavailable" });
  if (verified.status !== "success") return finish({ ok: false, error: "payment_not_verified" });
  if (
    (verified.amount !== undefined && verified.amount !== tx.amount) ||
    (verified.currency !== undefined && verified.currency !== tx.currency)
  ) {
    return finish({ ok: false, error: "amount_mismatch" });
  }
  if (tx.status !== "success") return finish({ ok: false, error: "payment_not_verified" });

  const { data: enrolment } = await db
    .from("enrollments")
    .select("id")
    .eq("student_id", tx.student_id)
    .eq("course_id", tx.course_id)
    .maybeSingle();
  if (!enrolment) return finish({ ok: false, error: "enrolment_missing" });

  const { data: profile } = await db
    .from("profiles")
    .select("email")
    .eq("id", tx.student_id)
    .maybeSingle();
  if (!profile?.email) return finish({ ok: false, error: "transaction_not_found", detail: "Student profile has no email." });

  let delivery = await ensurePurchaseEmailRecord(db, deps, {
    transactionReference: reference,
    emailType: accessEmailTypeFor(tx),
    recipient: String(profile.email),
    courseId: tx.course_id,
    studentId: tx.student_id,
  });

  if (delivery.status === "delivered") return finish({ ok: false, error: "already_delivered" });
  if (delivery.status === "suppressed") return finish({ ok: false, error: "recipient_suppressed" });
  if (delivery.status === "bounced") return finish({ ok: false, error: "recipient_bounced" });

  // An earlier send was accepted but never confirmed: resolve it against the
  // provider before deciding. Never resend on top of a possibly-delivered mail.
  if ((delivery.status === "accepted" || delivery.status === "delayed") && delivery.provider_message_id) {
    const read = await deps.getResendEmailStatus(delivery.provider_message_id);
    if (!read) return finish({ ok: false, error: "delivery_unconfirmed" });
    const outcome = await applyProviderStatusRead(db, deps, delivery, read);
    if (outcome === "delivered") return finish({ ok: false, error: "already_delivered" });
    if (outcome === "bounced") return finish({ ok: false, error: "recipient_bounced" });
    if (outcome === "suppressed") return finish({ ok: false, error: "recipient_suppressed" });
    if (outcome === "still_pending" || outcome === "flagged") {
      return finish({ ok: false, error: "delivery_in_progress" });
    }
    // outcome === "failed": provider confirmed non-delivery — resend is safe.
    delivery = (await loadDeliveryById(db, delivery.id)) ?? delivery;
  }

  const rendered = await deps.renderAccessEmail(tx);
  if (!rendered) return finish({ ok: false, error: "render_failed" });

  const result = await attemptSend(db, deps, delivery, rendered, { allowAccepted: true });
  if (!result.sent) {
    return finish({
      ok: false,
      error: result.reason === "claim_lost" ? "claim_lost" : "send_failed",
      detail: result.error,
    });
  }
  return finish({ ok: true, messageId: result.messageId, delivery: result.delivery });
}

/* ------------------------------------------------------------------------ */
/* Alternative-email account recovery (support process)                      */
/* ------------------------------------------------------------------------ */

export type AccountRecoveryResult =
  | { ok: true; messageId?: string; delivery: DeliveryRow }
  | {
      ok: false;
      error:
        | "verification_required"
        | "invalid_email"
        | "email_unchanged"
        | "email_in_use"
        | "already_recovered"
        | "recovery_unavailable"
        | "account_update_failed"
        | "transaction_not_found"
        | "not_a_course_purchase"
        | "verification_unavailable"
        | "payment_not_verified"
        | "amount_mismatch"
        | "enrolment_missing"
        | "already_delivered"
        | "delivery_in_progress"
        | "delivery_unconfirmed"
        | "claim_lost"
        | "render_failed"
        | "send_failed";
      detail?: string;
      /** True when the login email was already moved before the failure —
       * the caller must not report "nothing changed" in that case. */
      emailChanged?: boolean;
    };

const RECOVERY_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function maskEmailForAudit(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return "***";
  return `${email.slice(0, Math.min(3, at))}***${email.slice(at)}`;
}

/**
 * Recover course access for a verified buyer whose registered email cannot
 * receive mail (bounced or suppressed at the provider), using an alternative
 * email the buyer provided through private support.
 *
 * Guards, in order: support must attest payment + identity verification ->
 * payment re-verified with Paystack (status + amount + currency) -> enrolment
 * confirmed -> the existing delivery must be genuinely unreachable (delivered
 * is refused; an in-flight acceptance is resolved against the provider first)
 * -> one recovery per purchase -> the new address must be valid, different,
 * and not another student's -> the login identity (auth + profile) is moved
 * -> a fresh account-setup access email is sent to the NEW address through
 * the tracked path. The old address is never emailed again, provider
 * suppression is never bypassed (if the new address is also suppressed, the
 * provider refuses it and the record flags again), no password is ever
 * exposed, and payment / enrolment / certificate records are never altered.
 */
export async function recoverPurchaseAccessWithNewEmail(
  db: Db,
  deps: PurchaseEmailDeps,
  transactionReference: string,
  opts: { newEmail: string; actor: string; paymentVerified: boolean; identityVerified: boolean },
): Promise<AccountRecoveryResult> {
  const reference = transactionReference.trim();
  const newEmail = opts.newEmail.trim().toLowerCase();
  const finish = async (result: AccountRecoveryResult): Promise<AccountRecoveryResult> => {
    await deps.audit({
      action: "purchase_email_recovery_email_change",
      targetId: reference || null,
      metadata: {
        actor: opts.actor,
        ok: result.ok,
        error: result.ok ? null : result.error,
        new_recipient: maskEmailForAudit(newEmail),
        email_changed: result.ok ? true : Boolean(!result.ok && result.emailChanged),
      },
    });
    return result;
  };

  if (!opts.paymentVerified || !opts.identityVerified) {
    return finish({ ok: false, error: "verification_required" });
  }
  if (!RECOVERY_EMAIL_RE.test(newEmail)) return finish({ ok: false, error: "invalid_email" });
  if (!deps.updateAccountEmail) return finish({ ok: false, error: "recovery_unavailable" });

  const tx = reference ? await loadTransaction(db, reference) : null;
  if (!tx) return finish({ ok: false, error: "transaction_not_found" });
  if (!tx.course_id || !tx.student_id) return finish({ ok: false, error: "not_a_course_purchase" });

  const verified = await deps.verifyPaystack(reference);
  if (!verified) return finish({ ok: false, error: "verification_unavailable" });
  if (verified.status !== "success") return finish({ ok: false, error: "payment_not_verified" });
  if (
    (verified.amount !== undefined && verified.amount !== tx.amount) ||
    (verified.currency !== undefined && verified.currency !== tx.currency)
  ) {
    return finish({ ok: false, error: "amount_mismatch" });
  }
  if (tx.status !== "success") return finish({ ok: false, error: "payment_not_verified" });

  const { data: enrolment } = await db
    .from("enrollments")
    .select("id")
    .eq("student_id", tx.student_id)
    .eq("course_id", tx.course_id)
    .maybeSingle();
  if (!enrolment) return finish({ ok: false, error: "enrolment_missing" });

  const { data: profile } = await db
    .from("profiles")
    .select("email")
    .eq("id", tx.student_id)
    .maybeSingle();
  if (!profile?.email) return finish({ ok: false, error: "transaction_not_found", detail: "Student profile has no email." });
  const oldEmail = String(profile.email).trim().toLowerCase();
  if (newEmail === oldEmail) return finish({ ok: false, error: "email_unchanged" });

  const { data: collisions } = await db
    .from("profiles")
    .select("id")
    .ilike("email", newEmail)
    .limit(8);
  if ((collisions ?? []).some((row: { id: string }) => row.id !== tx.student_id)) {
    return finish({ ok: false, error: "email_in_use" });
  }

  let delivery = await ensurePurchaseEmailRecord(db, deps, {
    transactionReference: reference,
    emailType: accessEmailTypeFor(tx),
    recipient: oldEmail,
    courseId: tx.course_id,
    studentId: tx.student_id,
  });

  if (delivery.recovered_at) return finish({ ok: false, error: "already_recovered" });
  if (delivery.status === "delivered") return finish({ ok: false, error: "already_delivered" });

  // An earlier send was accepted but never confirmed: resolve it against the
  // provider before deciding the address is unreachable.
  if ((delivery.status === "accepted" || delivery.status === "delayed") && delivery.provider_message_id) {
    const read = await deps.getResendEmailStatus(delivery.provider_message_id);
    if (!read) return finish({ ok: false, error: "delivery_unconfirmed" });
    const outcome = await applyProviderStatusRead(db, deps, delivery, read);
    if (outcome === "delivered") return finish({ ok: false, error: "already_delivered" });
    if (outcome === "still_pending" || outcome === "flagged") {
      return finish({ ok: false, error: "delivery_in_progress" });
    }
    delivery = (await loadDeliveryById(db, delivery.id)) ?? delivery;
    if (delivery.recovered_at) return finish({ ok: false, error: "already_recovered" });
  }

  const moved = await deps.updateAccountEmail(tx.student_id, newEmail);
  if (!moved.ok) return finish({ ok: false, error: moved.error });

  // Point the logical delivery record at the new address and reset it for a
  // fresh tracked send. Attempt history is preserved; the recovery is stamped
  // on the record, which is also what enforces one recovery per purchase.
  const nowIso = iso(deps.now());
  const resetPatch = {
    recipient: newEmail,
    status: "pending" as DeliveryStatus,
    provider_message_id: null,
    next_retry_at: null,
    delivered_at: null,
    last_error: null,
    flagged_for_intervention: false,
    recovered_to: newEmail,
    recovered_at: nowIso,
    updated_at: nowIso,
  };
  await db.from("purchase_email_deliveries").update(resetPatch).eq("id", delivery.id);
  delivery = { ...delivery, ...resetPatch };

  const rendered = await deps.renderAccessEmail(tx);
  if (!rendered || rendered.to.trim().toLowerCase() !== newEmail) {
    // The address has moved but the email could not be prepared: leave the
    // record in a retryable failed state so the worker sends it later.
    await db
      .from("purchase_email_deliveries")
      .update({ status: "failed", last_error: "Recovery email could not be prepared.", next_retry_at: nowIso, updated_at: nowIso })
      .eq("id", delivery.id);
    return finish({ ok: false, error: "render_failed", emailChanged: true });
  }

  const result = await attemptSend(db, deps, delivery, rendered, {});
  if (!result.sent) {
    return finish({
      ok: false,
      error: result.reason === "claim_lost" ? "claim_lost" : "send_failed",
      detail: result.error,
      emailChanged: true,
    });
  }
  return finish({ ok: true, messageId: result.messageId, delivery: result.delivery });
}
