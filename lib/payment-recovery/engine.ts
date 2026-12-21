/**
 * Payment recovery engine. No framework imports: every side effect is injected
 * through RecoveryDeps, so the same code runs in production and in tests.
 *
 * Grouping: one open group per (lowercased customer email, course). Every Paystack
 * reference for that order is an attempt in the group. A verified payment on any
 * attempt, or a confirmed bank transfer, closes the whole group and stops all email.
 */
import {
  recoveryPaymentUrl,
  RECOVERY_SEQUENCE,
  USD_RECOVERY_SEQUENCE,
  RECOVERY_TEST_COURSE_ID,
  RECOVERY_TEST_GROUP_EMAIL,
  RECOVERY_TEST_RECIPIENT,
  USD_RECOVERY_TEST_RECIPIENT,
  clampToSendWindow,
  usdRecoveryPaymentUrl,
  isExcludedRecoveryEmail,
  isRecoveryEligibleGroup,
  type RecoveryConfig,
} from "./config";
import {
  classifyVerification,
  pendingRecheckMs,
  verifyBackoffMs,
  UNRESOLVED_ATTEMPT,
  type VerifyOutcome,
} from "./status";
import { firstNameFrom, renderRecoveryEmail, type RecoveryStep } from "./templates";
import { renderUsdRecoveryEmail } from "./templates-usd";

export type Db = { from(table: string): any };

export type Group = {
  id: string;
  customer_email: string;
  customer_name: string | null;
  customer_phone: string | null;
  student_id: string | null;
  course_id: string | null;
  product_type: "course" | "offer" | "bundle" | "certificate" | "digital_product" | "legacy";
  product_id: string;
  product_context: Record<string, unknown>;
  product_title: string;
  amount_kobo: number;
  currency: string;
  /** 'paystack' (default, NGN) or 'bachs' (USD payment links). */
  provider?: string;
  payment_status: string;
  recovery_status: string;
  is_open: boolean;
  source: string;
  failure_reason: string | null;
  bank_reference: string;
  retry_token: string;
  first_attempt_at: string;
  failed_at: string | null;
  abandoned_at: string | null;
  next_message_at: string | null;
  initial_sent_at: string | null;
  last_email_at: string | null;
  last_email_step: string | null;
  emails_sent: number;
  created_at?: string;
};

export type Attempt = {
  id: string;
  group_id: string;
  reference: string;
  provider?: string;
  source: string;
  status: string;
  amount_kobo: number;
  verify_count: number;
  verify_failures: number;
  created_at: string;
  next_verify_at: string;
};

export type SendResult = { messageId?: string; error?: string; skipped?: boolean };

/** How an outside-the-group ownership match was established. */
export type AlreadyPaidMatch = { matched: "transaction" | "enrollment" };

export type RecoveryDeps = {
  now: () => number;
  config: RecoveryConfig;
  siteUrl: string;
  randomToken: (bytes: number) => string;
  newReference: () => string;
  verify: (reference: string) => Promise<VerifyOutcome>;
  /**
   * Bachs groups are verified ONLY through this (checkout-session API),
   * never through Paystack. When absent, Bachs attempts stay pending —
   * they are never verified against the wrong gateway.
   */
  verifyBachs?: (reference: string, group: Group) => Promise<VerifyOutcome>;
  /** Existing successful-payment flow (lib/guest-checkout completePaidCheckout). Idempotent. */
  completePaidCheckout: (reference: string) => Promise<{ ok: boolean; error?: string }>;
  /** Fulfil a verified external Paystack Payment Page success using stored catalog attribution. */
  completeExternalPayment?: (reference: string, group: Group) => Promise<{ ok: boolean; error?: string }>;
  /** Set when this customer already owns the product outside this group (a successful
   * transaction elsewhere, or an enrolment). Suppresses recovery email only: an
   * association match is never recorded as a payment of this group. */
  isAlreadyPaid: (group: Group) => Promise<AlreadyPaidMatch | null>;
  sendEmail: (params: {
    to: string;
    subject: string;
    html: string;
    text?: string;
    from?: string;
    replyTo?: string;
    idempotencyKey: string;
    tags: Array<{ name: string; value: string }>;
  }) => Promise<SendResult>;
  /** Current product availability from trusted server-side tables. The original server-calculated amount is kept as the retry quote. */
  loadProduct: (group: Group) => Promise<{ title: string; priceKobo: number; available: boolean } | null>;
  /** Inserts the pending transactions row for a retry, same shape as normal checkout. */
  createPendingTransaction: (params: { reference: string; group: Group; amountKobo: number }) => Promise<void>;
  initializePaystack: (params: {
    reference: string;
    group: Group;
    amountKobo: number;
  }) => Promise<{ authorizationUrl: string }>;
  /** Existing enrolment path for a confirmed bank transfer. Idempotent on the bank reference. */
  fulfilBankTransfer: (group: Group) => Promise<{ ok: boolean; error?: string }>;
};

const PAID_STATUSES = new Set(["successful", "bank_transfer_confirmed"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function iso(ms: number) {
  return new Date(ms).toISOString();
}

/** Provider sending window: USD groups use the Bachs window, NGN groups the shared one. */
function sendWindowFor(group: Pick<Group, "provider">, cfg: RecoveryConfig) {
  return group.provider === "bachs" ? cfg.bachsSendWindow : cfg.sendWindow;
}

/** Start of the next Africa/Lagos day's USD sending window (daily-cap postponement). */
function nextBachsWindowStart(now: number, cfg: RecoveryConfig) {
  const LAGOS = 3_600_000;
  const local = now + LAGOS;
  const dayStart = Math.floor(local / 86_400_000) * 86_400_000;
  return dayStart + 86_400_000 + cfg.bachsSendWindow.startMinutes * 60_000 - LAGOS;
}

/** USD recovery emails already sent in the current Africa/Lagos day. */
async function countBachsSentToday(db: Db, now: number): Promise<number> {
  const LAGOS = 3_600_000;
  const local = now + LAGOS;
  const dayStartUtc = Math.floor(local / 86_400_000) * 86_400_000 - LAGOS;
  const { data: groups } = await db
    .from("payment_recovery_groups")
    .select("id")
    .eq("provider", "bachs");
  const ids = ((groups ?? []) as Array<{ id: string }>).map((g) => g.id);
  if (!ids.length) return 0;
  const { data: messages } = await db
    .from("payment_recovery_messages")
    .select("id")
    .in("group_id", ids)
    .eq("status", "sent")
    .gte("sent_at", iso(dayStartUtc));
  return ((messages ?? []) as unknown[]).length;
}

export function isValidRecoveryEmail(email: string | null | undefined) {
  return Boolean(email && email.length <= 254 && EMAIL_RE.test(email));
}

function isDuplicate(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  return error.code === "23505" || /duplicate/i.test(error.message ?? "");
}

async function event(db: Db, groupId: string, kind: string, detail: Record<string, unknown> = {}, actorId?: string | null) {
  await db.from("payment_recovery_events").insert({
    group_id: groupId,
    kind,
    detail,
    actor_id: actorId ?? null,
  });
}

async function loadGroup(db: Db, id: string): Promise<Group | null> {
  const { data } = await db.from("payment_recovery_groups").select("*").eq("id", id).maybeSingle();
  return (data as Group | null) ?? null;
}

async function updateGroup(db: Db, id: string, patch: Record<string, unknown>, now: number) {
  await db
    .from("payment_recovery_groups")
    .update({ ...patch, updated_at: iso(now) })
    .eq("id", id);
}

export function generateBankReference(randomToken: (bytes: number) => string) {
  return `DSX-REC-${randomToken(3).toUpperCase()}`;
}

/* ------------------------------------------------------------------------ */
/* Capture                                                                   */
/* ------------------------------------------------------------------------ */

export async function registerCheckoutAttempt(
  db: Db,
  deps: RecoveryDeps,
  input: {
    reference: string;
    email: string;
    fullName?: string | null;
    phone?: string | null;
    studentId?: string | null;
    courseId?: string | null;
    productType?: "course" | "offer" | "bundle" | "certificate" | "digital_product" | "legacy";
    productId?: string | null;
    productContext?: Record<string, unknown>;
    attemptCreatedAt?: string | null;
    verifyImmediately?: boolean;
    productTitle: string;
    amountKobo: number;
    currency?: string;
    source?: "checkout" | "retry" | "historical" | "payment_page";
    provider?: "paystack" | "bachs";
    groupId?: string;
  },
): Promise<{ ok: boolean; groupId?: string; reason?: string }> {
  const now = deps.now();
  const email = input.email.trim().toLowerCase();
  if (!isValidRecoveryEmail(email)) return { ok: false, reason: "invalid_email" };
  // Internal test addresses never enter recovery (see RECOVERY_EXCLUDED_EMAILS).
  if (isExcludedRecoveryEmail(email)) return { ok: false, reason: "excluded_test_address" };
  if (!(input.amountKobo > 0)) return { ok: false, reason: "invalid_amount" };
  if (
    !isRecoveryEligibleGroup({
      provider: input.provider ?? "paystack",
      amount_kobo: input.amountKobo,
      product_title: input.productTitle,
      product_id: input.productId ?? input.courseId ?? null,
      course_id: input.courseId ?? null,
      product_context: input.productContext ?? null,
    })
  ) {
    return { ok: false, reason: "not_recovery_product" };
  }
  const productType = input.productType ?? "course";
  const productId = input.productId ?? input.courseId ?? null;
  if (!productId) return { ok: false, reason: "invalid_product" };
  const parsedCreatedAt = input.attemptCreatedAt ? Date.parse(input.attemptCreatedAt) : now;
  const attemptCreatedAt = Number.isFinite(parsedCreatedAt) && parsedCreatedAt <= now
    ? iso(parsedCreatedAt)
    : iso(now);

  // Reference-first idempotency: a Paystack reference belongs to exactly one
  // group for its whole life (payment_recovery_attempts.reference is globally
  // unique). Re-imports of a known reference — the Payment Page pull re-lists
  // every failed/abandoned row for hours — must attach to that group, never
  // create a second one. Before this check, once the owning group closed, the
  // next pull created an empty zombie group for the same checkout: its attempt
  // insert failed on the unique reference index, the error was swallowed, and
  // a phantom attempt_created event was written every cycle, while all
  // verification stayed on the original group's attempt rows.
  if (!input.groupId) {
    const { data: known } = await db
      .from("payment_recovery_attempts")
      .select("id, group_id")
      .eq("reference", input.reference)
      .limit(1);
    const knownAttempt = ((known ?? []) as Array<{ id: string; group_id: string }>)[0];
    if (knownAttempt) {
      return { ok: true, groupId: knownAttempt.group_id, reason: "already_tracked" };
    }
  }

  let group: Group | null = null;
  if (input.groupId) {
    group = await loadGroup(db, input.groupId);
  } else {
    const found = await db
      .from("payment_recovery_groups")
      .select("*")
      .eq("customer_email", email)
      .eq("product_type", productType)
      .eq("product_id", productId)
      .eq("is_open", true)
      .maybeSingle();
    group = (found.data as Group | null) ?? null;
  }

  if (!group) {
    for (let i = 0; i < 3 && !group; i++) {
      const insert = await db
        .from("payment_recovery_groups")
        .insert({
          customer_email: email,
          customer_name: input.fullName?.trim() || null,
          customer_phone: input.phone?.trim() || null,
          student_id: input.studentId ?? null,
          course_id: input.courseId ?? null,
          product_type: productType,
          product_id: productId,
          product_context: input.productContext ?? {},
          product_title: input.productTitle,
          amount_kobo: input.amountKobo,
          currency: input.currency ?? "NGN",
          // Only Bachs rows name the provider explicitly; Paystack inserts
          // stay byte-identical and take the column default ('paystack').
          ...(input.provider === "bachs" ? { provider: "bachs" } : {}),
          payment_status: "awaiting_payment",
          source: input.source === "historical" ? "historical" : input.source === "payment_page" ? "payment_page" : "checkout",
          bank_reference: generateBankReference(deps.randomToken),
          retry_token: deps.randomToken(24),
          first_attempt_at: attemptCreatedAt,
        })
        .select("*")
        .maybeSingle();
      if (!insert.error && insert.data) {
        group = insert.data as Group;
        await event(db, group.id, "group_created", { reference: input.reference, source: input.source ?? "checkout" });
        break;
      }
      if (!isDuplicate(insert.error)) return { ok: false, reason: insert.error?.message ?? "insert_failed" };
      // Lost a race on the open-group index or a reference collision: read the winner.
      const again = await db
        .from("payment_recovery_groups")
        .select("*")
        .eq("customer_email", email)
        .eq("product_type", productType)
        .eq("product_id", productId)
        .eq("is_open", true)
        .maybeSingle();
      group = (again.data as Group | null) ?? null;
    }
    if (!group) return { ok: false, reason: "group_unavailable" };
  } else {
    await updateGroup(
      db,
      group.id,
      {
        customer_name: group.customer_name ?? (input.fullName?.trim() || null),
        customer_phone: group.customer_phone ?? (input.phone?.trim() || null),
        student_id: group.student_id ?? input.studentId ?? null,
        product_context: input.productContext ?? group.product_context ?? {},
        product_title: input.productTitle,
        amount_kobo: input.amountKobo,
        payment_status: PAID_STATUSES.has(group.payment_status) ? group.payment_status : "awaiting_payment",
      },
      now,
    );
  }

  // First Paystack verification is deliberately NOT tied to the email
  // delays: an attempt is first verified 10 minutes after capture, so a
  // success is fulfilled promptly and a failure/abandon is confirmed in
  // time for Email 1 to go out 30 minutes after that confirmation
  // (afterTerminal adds the configured delay to the terminal moment).
  const firstVerify = now + Math.min(deps.config.failedDelayMs, deps.config.abandonedDelayMs, 10 * 60_000);
  const attempt = await db.from("payment_recovery_attempts").insert({
    group_id: group.id,
    ...(input.provider === "bachs" ? { provider: "bachs" } : {}),
    reference: input.reference,
    source: input.source ?? "checkout",
    status: "awaiting_payment",
    amount_kobo: input.amountKobo,
    created_at: attemptCreatedAt,
    next_verify_at: iso(input.source === "historical" || input.verifyImmediately ? now : firstVerify),
  });
  if (attempt.error) {
    if (!isDuplicate(attempt.error)) {
      return { ok: false, groupId: group.id, reason: attempt.error.message };
    }
    // Lost a race on the unique reference index: the reference is tracked by
    // whichever group won. Never write an attempt_created event for an
    // attempt row that does not exist.
    return { ok: true, groupId: group.id, reason: "already_tracked" };
  }
  await event(db, group.id, "attempt_created", { reference: input.reference, source: input.source ?? "checkout" });
  return { ok: true, groupId: group.id };
}

/** Webhook hint (charge.failed etc.): verify this reference on the next run. Never trusted alone. */
export async function nudgeVerification(db: Db, deps: RecoveryDeps, reference: string) {
  await db
    .from("payment_recovery_attempts")
    .update({ next_verify_at: iso(deps.now()) })
    .eq("reference", reference)
    .in("status", UNRESOLVED_ATTEMPT as unknown as string[]);
}

/* ------------------------------------------------------------------------ */
/* Paid: close the whole group                                               */
/* ------------------------------------------------------------------------ */

export async function markGroupPaid(
  db: Db,
  deps: RecoveryDeps,
  groupId: string,
  params: { via: "paystack" | "bank_transfer" | "bachs"; reference: string | null; amountKobo: number; actorId?: string | null },
) {
  // A Paystack payment is only ever recorded against the verified transaction
  // reference that proves it. An association match (the customer already owns
  // the product) is not a payment of this group: close those groups with
  // markGroupAlreadyOwned instead, so no path can fabricate a payment record.
  if (params.via !== "bank_transfer" && !params.reference) {
    throw new Error(`markGroupPaid: a ${params.via} payment cannot be recorded without its transaction reference`);
  }
  const now = deps.now();
  const group = await loadGroup(db, groupId);
  if (!group || !group.is_open) return { changed: false };
  const recovered = group.emails_sent > 0;
  const result = await db
    .from("payment_recovery_groups")
    .update({
      is_open: false,
      payment_status: params.via === "bank_transfer" ? "bank_transfer_confirmed" : "successful",
      recovery_status: recovered ? "recovered" : "cancelled",
      recovered_at: iso(now),
      recovered_via: params.via,
      recovered_reference: params.reference,
      recovered_amount_kobo: params.amountKobo,
      recovered_after_step: recovered ? group.last_email_step : null,
      payment_method: params.via,
      next_message_at: null,
      closed_at: iso(now),
      updated_at: iso(now),
    })
    .eq("id", groupId)
    .eq("is_open", true)
    .select("id");
  const changed = (result.data?.length ?? 0) > 0;
  if (changed) {
    await event(db, groupId, recovered ? "recovered" : "paid", {
      via: params.via,
      reference: params.reference,
      amount_kobo: params.amountKobo,
    }, params.actorId);
  }
  return { changed };
}

/**
 * Close a group because the customer already owns the product outside this
 * group (isAlreadyPaid association match). This suppresses recovery email, but
 * it is NOT a payment of this group: payment_status keeps whatever Paystack
 * verification established for the group's own attempts, no recovered_* fields
 * are set, and the close is recorded as `closed_already_owned`, never `paid`,
 * so analytics never count it as a recovery or as revenue.
 */
export async function markGroupAlreadyOwned(
  db: Db,
  deps: RecoveryDeps,
  groupId: string,
  params: { matched: AlreadyPaidMatch["matched"]; actorId?: string | null },
) {
  const now = deps.now();
  const group = await loadGroup(db, groupId);
  if (!group || !group.is_open) return { changed: false };
  const result = await db
    .from("payment_recovery_groups")
    .update({
      is_open: false,
      recovery_status: "cancelled",
      next_message_at: null,
      closed_at: iso(now),
      updated_at: iso(now),
    })
    .eq("id", groupId)
    .eq("is_open", true)
    .select("id");
  const changed = (result.data?.length ?? 0) > 0;
  if (changed) {
    await event(db, groupId, "closed_already_owned", {
      via: "association",
      matched: params.matched,
    }, params.actorId);
  }
  return { changed };
}

/**
 * Close a group whose customer address is an excluded internal test
 * address (RECOVERY_EXCLUDED_EMAILS). Same close shape as
 * markGroupAlreadyOwned: the verified payment status is never touched,
 * no payment is recorded, and the close is auditable via its event.
 */
export async function markGroupTestAddress(
  db: Db,
  deps: RecoveryDeps,
  groupId: string,
  params: { actorId?: string | null } = {},
) {
  const now = deps.now();
  const group = await loadGroup(db, groupId);
  if (!group || !group.is_open) return { changed: false };
  const result = await db
    .from("payment_recovery_groups")
    .update({
      is_open: false,
      recovery_status: "cancelled",
      next_message_at: null,
      closed_at: iso(now),
      updated_at: iso(now),
    })
    .eq("id", groupId)
    .eq("is_open", true)
    .select("id");
  const changed = (result.data?.length ?? 0) > 0;
  if (changed) {
    await event(db, groupId, "closed_test_address", { reason: "test_address_excluded" }, params.actorId);
  }
  return { changed };
}

/**
 * Close a surplus open group for a checkout that another group already tracks.
 * Auditable, never a payment: payment_status is left exactly as verified, no
 * recovered_* fields are set, no paid/recovered event is written, and the
 * group stops being message-eligible because it is no longer open.
 */
export async function markGroupDuplicate(
  db: Db,
  deps: RecoveryDeps,
  groupId: string,
  params: { duplicateOf: string; actorId?: string | null },
) {
  const now = deps.now();
  const group = await loadGroup(db, groupId);
  if (!group || !group.is_open) return { changed: false };
  const result = await db
    .from("payment_recovery_groups")
    .update({
      is_open: false,
      recovery_status: "cancelled",
      next_message_at: null,
      closed_at: iso(now),
      updated_at: iso(now),
    })
    .eq("id", groupId)
    .eq("is_open", true)
    .select("id");
  const changed = (result.data?.length ?? 0) > 0;
  if (changed) {
    await event(db, groupId, "closed_duplicate", { duplicate_of: params.duplicateOf }, params.actorId);
  }
  return { changed };
}

function groupIdentityKey(g: Group) {
  // Provider is part of the identity: an NGN Paystack group and a USD
  // Bachs group for the same email + course are different orders and
  // must never dedupe into each other.
  return `${g.customer_email.toLowerCase()}|${g.provider ?? "paystack"}|${g.course_id ?? g.product_id}`;
}

/**
 * One checkout = one active recovery sequence. The reference-first check in
 * registerCheckoutAttempt stops new duplicates; this pass repairs duplicates
 * that already exist:
 *  - several OPEN groups share one checkout identity: the group that owns the
 *    attempt rows (oldest first) stays; the rest close as duplicates.
 *  - an OPEN group owns NO attempt rows while a sibling group (open or
 *    closed) owns them: the empty group is a re-import zombie (its attempt
 *    inserts failed on the unique reference index) and closes as a duplicate
 *    of the attempt-owning group. This is the DSX-REC-B722EF shape.
 * An open group with no attempts and no attempt-owning sibling is left alone:
 * it can never become due, and there is nothing to attribute it to.
 */
export async function dedupeOpenGroups(db: Db, deps: RecoveryDeps) {
  const { data } = await db.from("payment_recovery_groups").select("*").eq("is_open", true);
  const open = ((data ?? []) as Group[]).slice();
  if (!open.length) return { openGroups: 0, closedDuplicates: 0 };

  const attemptCounts = new Map<string, number>();
  const countAttempts = async (ids: string[]) => {
    for (let i = 0; i < ids.length; i += 200) {
      const { data: rows } = await db
        .from("payment_recovery_attempts")
        .select("group_id")
        .in("group_id", ids.slice(i, i + 200));
      for (const r of (rows ?? []) as Array<{ group_id: string }>) {
        attemptCounts.set(r.group_id, (attemptCounts.get(r.group_id) ?? 0) + 1);
      }
    }
  };
  await countAttempts(open.map((g) => g.id));

  const byIdentity = new Map<string, Group[]>();
  for (const g of open) {
    const key = groupIdentityKey(g);
    byIdentity.set(key, [...(byIdentity.get(key) ?? []), g]);
  }

  let closedDuplicates = 0;
  for (const siblings of byIdentity.values()) {
    // Sibling groups of any status with the same identity (for zombie repair).
    const email = siblings[0].customer_email.toLowerCase();
    const { data: allRows } = await db
      .from("payment_recovery_groups")
      .select("*")
      .eq("customer_email", email);
    const identity = groupIdentityKey(siblings[0]);
    const all = ((allRows ?? []) as Group[]).filter((g) => groupIdentityKey(g) === identity);
    const missing = all.filter((g) => !attemptCounts.has(g.id)).map((g) => g.id);
    if (missing.length) await countAttempts(missing);

    const byAge = (a: Group, b: Group) =>
      String(a.created_at ?? a.first_attempt_at).localeCompare(String(b.created_at ?? b.first_attempt_at));
    const has = (g: Group) => (attemptCounts.get(g.id) ?? 0) > 0;
    const keeperOpen = siblings.filter(has).sort(byAge)[0] ?? null;
    const anyOwner = all.filter(has).sort(byAge)[0] ?? null;

    for (const g of siblings) {
      if (keeperOpen && g.id === keeperOpen.id) continue;
      // Empty zombie: close against whichever group owns the attempts.
      // Surplus open group with attempts: close against the keeper open group.
      const target = has(g) ? keeperOpen : keeperOpen ?? anyOwner;
      if (!target) continue; // orphan with nothing to attribute to
      const r = await markGroupDuplicate(db, deps, g.id, { duplicateOf: target.id });
      if (r.changed) closedDuplicates += 1;
    }
  }
  return { openGroups: open.length, closedDuplicates };
}

/** Called after the existing success flow fulfils a reference (webhook or reconcile). */
export async function markPaidByReference(
  db: Db,
  deps: RecoveryDeps,
  reference: string,
  fallback?: { email: string | null; courseId: string | null; amountKobo: number },
) {
  const { data: attempt } = await db
    .from("payment_recovery_attempts")
    .select("id, group_id, amount_kobo, provider")
    .eq("reference", reference)
    .maybeSingle();
  if (attempt) {
    await db
      .from("payment_recovery_attempts")
      .update({ status: "successful", paystack_status: "success", updated_at: iso(deps.now()) })
      .eq("id", attempt.id);
    return markGroupPaid(db, deps, attempt.group_id, {
      via: attempt.provider === "bachs" ? "bachs" : "paystack",
      reference,
      amountKobo: attempt.amount_kobo,
    });
  }
  if (fallback?.email && fallback.courseId) {
    const { data: group } = await db
      .from("payment_recovery_groups")
      .select("id")
      .eq("customer_email", fallback.email.trim().toLowerCase())
      .eq("course_id", fallback.courseId)
      .eq("is_open", true)
      .maybeSingle();
    if (group) {
      return markGroupPaid(db, deps, group.id, { via: "paystack", reference, amountKobo: fallback.amountKobo });
    }
  }
  return { changed: false };
}

/* ------------------------------------------------------------------------ */
/* Reconciliation                                                            */
/* ------------------------------------------------------------------------ */

async function afterTerminal(db: Db, deps: RecoveryDeps, groupId: string, kind: "failed" | "abandoned", reason: string) {
  const now = deps.now();
  const group = await loadGroup(db, groupId);
  if (!group || !group.is_open || PAID_STATUSES.has(group.payment_status)) return;
  if (group.payment_status === "bank_transfer_pending") return;

  const patch: Record<string, unknown> = {
    payment_status: kind,
    failure_reason: reason,
  };
  if (kind === "failed") patch.failed_at = group.failed_at ?? iso(now);
  else patch.abandoned_at = group.abandoned_at ?? iso(now);

  if (group.recovery_status === "none") {
    if (group.customer_email.trim().toLowerCase() === RECOVERY_TEST_GROUP_EMAIL) {
      // Admin test group (see ensureRecoveryTestGroup): record the payment
      // outcome, but never schedule the recovery sequence for it — its only
      // job is carrying a real retry link for the owner's test sends.
    } else if (!isValidRecoveryEmail(group.customer_email)) {
      patch.recovery_status = "no_email";
    } else {
      const due =
        kind === "failed"
          ? now + deps.config.failedDelayMs
          : Math.max(Date.parse(group.first_attempt_at) + deps.config.abandonedDelayMs, now);
      patch.recovery_status = "scheduled";
      patch.next_message_at = iso(clampToSendWindow(due, sendWindowFor(group, deps.config)));
    }
  }
  await updateGroup(db, groupId, patch, now);
  await event(db, groupId, kind, { reason });
}

export async function reconcileAttempts(db: Db, deps: RecoveryDeps, limit?: number) {
  const now = deps.now();
  const max = limit ?? deps.config.batchLimit;
  const { data, error } = await db
    .from("payment_recovery_attempts")
    .select("*")
    .in("status", UNRESOLVED_ATTEMPT as unknown as string[])
    .lte("next_verify_at", iso(now))
    .order("next_verify_at", { ascending: true })
    .limit(max);
  if (error) return { ok: false as const, error: error.message };

  const summary = { checked: 0, successful: 0, failed: 0, abandoned: 0, reversed: 0, pending: 0, unreachable: 0, expired: 0, mismatch: 0 };
  for (const attempt of (data ?? []) as Attempt[]) {
    summary.checked += 1;
    const group = await loadGroup(db, attempt.group_id);
    if (!group) continue;
    const ageMs = now - Date.parse(attempt.created_at);

    if (ageMs > deps.config.verifyMaxAgeMs) {
      await db.from("payment_recovery_attempts").update({ status: "expired", updated_at: iso(now) }).eq("id", attempt.id);
      summary.expired += 1;
      continue;
    }

    const isBachs = group.provider === "bachs" || attempt.provider === "bachs";
    const outcome = isBachs
      ? deps.verifyBachs
        ? await deps.verifyBachs(attempt.reference, group)
        : { kind: "error" as const, message: "bachs_verification_unavailable" }
      : await deps.verify(attempt.reference);
    const base = {
      verify_count: attempt.verify_count + 1,
      last_verified_at: iso(now),
      updated_at: iso(now),
      paystack_status: outcome.kind === "ok" ? outcome.status : outcome.kind,
      ...(outcome.kind === "ok"
        ? { gateway_response: outcome.gatewayResponse ?? null, channel: outcome.channel ?? null }
        : {}),
    };
    const c = classifyVerification({
      outcome,
      ageMs,
      abandonAfterMs: deps.config.abandonedDelayMs,
      expectedAmountKobo: attempt.amount_kobo,
      expectedCurrency: group.currency,
    });

    if (c.next === "successful") {
      const done = (isBachs || attempt.source === "payment_page") && deps.completeExternalPayment
        ? await deps.completeExternalPayment(attempt.reference, group)
        : await deps.completePaidCheckout(attempt.reference);
      if (done.ok) {
        await db.from("payment_recovery_attempts").update({ ...base, status: "successful" }).eq("id", attempt.id);
        await markGroupPaid(db, deps, group.id, { via: isBachs ? "bachs" : "paystack", reference: attempt.reference, amountKobo: attempt.amount_kobo });
        summary.successful += 1;
      } else {
        // Paid but fulfilment did not finish: keep checking, never email.
        await db
          .from("payment_recovery_attempts")
          .update({ ...base, status: "processing", next_verify_at: iso(now + deps.config.verifyIntervalMs) })
          .eq("id", attempt.id);
        await event(db, group.id, "fulfilment_retry", { reference: attempt.reference, error: done.error ?? null });
        summary.pending += 1;
      }
      continue;
    }
    if (c.next === "amount_mismatch") {
      await db
        .from("payment_recovery_attempts")
        .update({ ...base, status: "processing", gateway_response: "amount_mismatch", next_verify_at: iso(now + 6 * 3_600_000) })
        .eq("id", attempt.id);
      await event(db, group.id, "amount_mismatch", { reference: attempt.reference });
      summary.mismatch += 1;
      continue;
    }
    if (c.next === "failed" || c.next === "abandoned") {
      await db.from("payment_recovery_attempts").update({ ...base, status: c.next }).eq("id", attempt.id);
      await afterTerminal(db, deps, group.id, c.next, c.reason);
      summary[c.next] += 1;
      continue;
    }
    if (c.next === "reversed") {
      await db.from("payment_recovery_attempts").update({ ...base, status: "reversed" }).eq("id", attempt.id);
      if (group.is_open && !PAID_STATUSES.has(group.payment_status)) {
        await updateGroup(db, group.id, { payment_status: "reversed", recovery_status: "cancelled", next_message_at: null }, now);
      }
      await event(db, group.id, "reversed", { reference: attempt.reference });
      summary.reversed += 1;
      continue;
    }
    // keep
    const failures = c.transient ? attempt.verify_failures + 1 : 0;
    const wait = c.transient
      ? verifyBackoffMs(failures, deps.config.verifyIntervalMs)
      : pendingRecheckMs(ageMs, deps.config.verifyIntervalMs);
    await db
      .from("payment_recovery_attempts")
      .update({ ...base, status: c.status, verify_failures: failures, next_verify_at: iso(now + wait) })
      .eq("id", attempt.id);
    if (c.transient) summary.unreachable += 1;
    else summary.pending += 1;
  }
  return { ok: true as const, ...summary };
}

/* ------------------------------------------------------------------------ */
/* Email sequence                                                            */
/* ------------------------------------------------------------------------ */

function sequenceFor(group?: Pick<Group, "provider">) {
  return group?.provider === "bachs" ? USD_RECOVERY_SEQUENCE : RECOVERY_SEQUENCE;
}

function sequenceIndex(step: string | null | undefined, group?: Pick<Group, "provider">) {
  const sequence = sequenceFor(group);
  if (!step) return -1;
  if (step === "manual") return 0;
  if (step === "final_48h" || step === "final_120h") return sequence.length - 1;
  return sequence.findIndex((s) => s.step === step);
}

/** Next email in this provider's sequence, or null after its final step. */
function nextStep(group: Group): RecoveryStep | null {
  if (!group.initial_sent_at) return "initial";
  if (!isRecoveryEligibleGroup(group)) return null;
  const idx = group.last_email_step ? sequenceIndex(group.last_email_step, group) : 0;
  if (idx < 0) return null;
  const next = sequenceFor(group)[idx + 1];
  return next ? next.step : null;
}

/**
 * When the email after `step` is due: offset from the first email, never sooner
 * than minGap after now, and always inside the Lagos sending window.
 */
function scheduleAfter(step: RecoveryStep, initialSentMs: number, sentMs: number, cfg: RecoveryConfig, group?: Pick<Group, "provider">) {
  const sequence = sequenceFor(group);
  const idx = Math.max(sequenceIndex(step, group), 0);
  const nextStep = sequence[idx + 1];
  const nextOffset = group?.provider === "bachs"
    ? (nextStep ? nextStep.afterInitialHours * 3_600_000 : undefined)
    : cfg.sequenceOffsetsMs[idx + 1];
  if (nextOffset === undefined) return null;
  if (group?.provider !== "bachs" && idx + 1 >= 3) {
    const local = initialSentMs + 3_600_000;
    const dayStart = Math.floor(local / 86_400_000) * 86_400_000;
    const nineAm = dayStart + (idx + 1) * 86_400_000 + 8 * 3_600_000;
    // Never two recovery emails on the same Lagos day, even when an
    // overdue email is caught up late: the next one waits for 09:00
    // Lagos on the following day.
    const sentLocal = sentMs + 3_600_000;
    const sentDayStart = Math.floor(sentLocal / 86_400_000) * 86_400_000;
    const nextDayNineAm = sentDayStart + 86_400_000 + 8 * 3_600_000;
    return Math.max(nineAm, nextDayNineAm, sentMs + cfg.minGapMs);
  }
  const due = Math.max(initialSentMs + nextOffset, sentMs + cfg.minGapMs);
  return clampToSendWindow(due, group ? sendWindowFor(group, cfg) : cfg.sendWindow);
}

async function isSuppressed(db: Db, email: string) {
  const { data } = await db
    .from("payment_recovery_suppressions")
    .select("reason")
    .eq("email", email.trim().toLowerCase())
    .maybeSingle();
  return (data?.reason as string | undefined) ?? null;
}

async function hasActiveAttempt(db: Db, groupId: string, now: number) {
  const { data } = await db
    .from("payment_recovery_attempts")
    .select("id, created_at")
    .eq("group_id", groupId)
    .in("status", UNRESOLVED_ATTEMPT as unknown as string[]);
  return ((data ?? []) as Array<{ created_at: string }>).some(
    (a) => now - Date.parse(a.created_at) < 2 * 3_600_000,
  );
}

async function hasSuccessfulAttempt(db: Db, groupId: string) {
  const { data } = await db
    .from("payment_recovery_attempts")
    .select("reference, amount_kobo")
    .eq("group_id", groupId)
    .eq("status", "successful")
    .limit(1);
  return ((data ?? []) as Array<{ reference: string; amount_kobo: number }>)[0] ?? null;
}

export function recoveryLinks(siteUrl: string, token: string) {
  const base = siteUrl.replace(/\/$/, "");
  return {
    retryUrl: `${base}/api/payment-recovery/retry?t=${encodeURIComponent(token)}`,
    optOutUrl: `${base}/api/payment-recovery/opt-out?t=${encodeURIComponent(token)}`,
  };
}

async function claimMessage(db: Db, groupId: string, step: RecoveryStep, manualSeq: number, toEmail: string, actorId?: string | null) {
  const insert = await db
    .from("payment_recovery_messages")
    .insert({ group_id: groupId, step, manual_seq: manualSeq, to_email: toEmail, status: "sending", created_by: actorId ?? null })
    .select("id, retry_count")
    .maybeSingle();
  if (!insert.error && insert.data) return { id: insert.data.id as string, retry: 0 };
  if (!isDuplicate(insert.error)) return null;
  const { data: existing } = await db
    .from("payment_recovery_messages")
    .select("id, status, retry_count")
    .eq("group_id", groupId)
    .eq("step", step)
    .eq("manual_seq", manualSeq)
    .maybeSingle();
  if (!existing || existing.status !== "failed") return null; // never drop: retry forever with backoff
  const cas = await db
    .from("payment_recovery_messages")
    .update({ status: "sending", retry_count: existing.retry_count + 1 })
    .eq("id", existing.id)
    .eq("status", "failed")
    .eq("retry_count", existing.retry_count)
    .select("id");
  return (cas.data?.length ?? 0) === 1 ? { id: existing.id as string, retry: existing.retry_count + 1 } : null;
}

async function loadProductSummary(db: Db, courseId: string | null) {
  if (!courseId) return null;
  const { data } = await db.from("courses").select("description").eq("id", courseId).maybeSingle();
  const text = (data?.description as string | null | undefined) ?? null;
  return text && text.trim() ? text : null;
}

/**
 * USD recovery CTA: the international dollar-only recovery landing
 * page, tagged with the abandoned product and price. Product key comes
 * from the group context (bachs_product_key), falling back to the
 * product_id ("bachs:<key>").
 */
function usdRecoveryCtaUrl(group: Group) {
  const key =
    typeof group.product_context?.bachs_product_key === "string" && group.product_context.bachs_product_key
      ? group.product_context.bachs_product_key
      : group.product_id.replace(/^bachs:/, "");
  return usdRecoveryPaymentUrl(key, group.amount_kobo);
}

async function deliver(
  db: Db,
  deps: RecoveryDeps,
  group: Group,
  step: RecoveryStep,
  manualSeq: number,
  actorId?: string | null,
): Promise<"sent" | "failed" | "skipped"> {
  const now = deps.now();
  // Final backstop: an excluded test address is never emailed, whatever
  // path reached deliver(). Callers close the group (processDueMessages /
  // sendManualRecoveryEmail); here we simply refuse to send.
  if (isExcludedRecoveryEmail(group.customer_email)) return "skipped";
  if (!isRecoveryEligibleGroup(group)) return "skipped";
  const claim = await claimMessage(db, group.id, step, manualSeq, group.customer_email, actorId);
  if (!claim) return "skipped";

  const links = recoveryLinks(deps.siteUrl, group.retry_token);
  const email = group.provider === "bachs"
    ? renderUsdRecoveryEmail({
        step,
        firstName: firstNameFrom(group.customer_name),
        productTitle: group.product_title,
        amountMinor: group.amount_kobo,
        paymentUrl: usdRecoveryCtaUrl(group),
        optOutUrl: links.optOutUrl,
      })
    : renderRecoveryEmail({
    step,
    firstName: firstNameFrom(group.customer_name),
    productTitle: group.product_title,
    amountKobo: group.amount_kobo,
    bankReference: group.bank_reference,
    paymentUrl: recoveryPaymentUrl({
      amountKobo: group.amount_kobo,
      emailNumber: Math.max(sequenceIndex(step, group), 0) + 1,
      productTitle: group.product_title,
      productId: group.product_id,
      courseId: group.course_id,
      productContext: group.product_context,
    }),
    optOutUrl: links.optOutUrl,
    reason: group.failed_at ? "failed" : "abandoned",
        productSummary: await loadProductSummary(db, group.course_id),
      });
  const result = await deps.sendEmail({
    to: group.customer_email,
    subject: email.subject,
    html: email.html,
    text: email.text,
    replyTo: "Bamzonline01@gmail.com",
    idempotencyKey: `payment-recovery/${group.id}/${step}/${manualSeq}`,
    tags: [
      { name: "category", value: "payment_recovery" },
      { name: "step", value: step },
    ],
  });

  if (result.messageId) {
    await db
      .from("payment_recovery_messages")
      .update({ status: "sent", resend_id: result.messageId, sent_at: iso(now), error: null, updated_at: iso(now) })
      .eq("id", claim.id);
    const initialMs = group.initial_sent_at ? Date.parse(group.initial_sent_at) : now;
    const next = step === "manual" && group.initial_sent_at ? group.next_message_at : (() => {
      const at = scheduleAfter(step, initialMs, now, deps.config, group);
      return at === null ? null : iso(Math.max(at, now));
    })();
    const finished = step === "final_288h" || (step !== "manual" && next === null);
    await updateGroup(
      db,
      group.id,
      {
        emails_sent: group.emails_sent + 1,
        last_email_at: iso(now),
        last_email_step: step === "manual" && group.last_email_step ? group.last_email_step : step,
        last_email_status: "sent",
        initial_sent_at: group.initial_sent_at ?? iso(now),
        recovery_status: finished ? "completed" : "in_progress",
        next_message_at: finished ? iso(now + deps.config.expireAfterFinalMs) : next,
      },
      now,
    );
    await event(db, group.id, "email_sent", { step, resend_id: result.messageId }, actorId);
    return "sent";
  }

  const status = result.skipped ? "suppressed" : "failed";
  await db
    .from("payment_recovery_messages")
    .update({ status, error: (result.error ?? "send_failed").slice(0, 500), updated_at: iso(now) })
    .eq("id", claim.id);
  const backoffMs = Math.min(30 * 60_000 * 2 ** Math.min(claim.retry, 4), 6 * 3_600_000);
  await updateGroup(db, group.id, { last_email_status: status, next_message_at: iso(now + backoffMs) }, now);
  await event(db, group.id, "email_failed", { step, error: (result.error ?? "send_failed").slice(0, 200) }, actorId);
  return "failed";
}

export async function processDueMessages(db: Db, deps: RecoveryDeps, limit?: number) {
  const now = deps.now();
  const { data, error } = await db
    .from("payment_recovery_groups")
    .select("*")
    .eq("is_open", true)
    .in("recovery_status", ["scheduled", "in_progress", "completed"])
    .lte("next_message_at", iso(now))
    .order("next_message_at", { ascending: true })
    .limit(limit ?? deps.config.batchLimit);
  if (error) return { ok: false as const, error: error.message };

  const summary = { due: 0, sent: 0, failed: 0, closedPaid: 0, closedAlreadyOwned: 0, closedTestAddress: 0, postponed: 0, suppressed: 0, expired: 0, capped: 0 };
  let bachsSentToday: number | null = null;
  for (const group of (data ?? []) as Group[]) {
    summary.due += 1;

    // A verified success on one of this group's own attempts? Close as paid,
    // never email. The reference is the Paystack proof of that payment.
    const success = await hasSuccessfulAttempt(db, group.id);
    if (success) {
      await markGroupPaid(db, deps, group.id, {
        via: group.provider === "bachs" ? "bachs" : "paystack",
        reference: success.reference,
        amountKobo: success.amount_kobo,
      });
      summary.closedPaid += 1;
      continue;
    }

    if (!isRecoveryEligibleGroup(group)) {
      await updateGroup(db, group.id, { is_open: false, recovery_status: "cancelled", next_message_at: null }, now);
      await event(db, group.id, "cancelled_not_recovery_product", { amount_kobo: group.amount_kobo });
      summary.suppressed += 1;
      continue;
    }

    // Already owns the product outside this group? Suppress the emails, but
    // never record a payment this group did not make.
    const owned = await deps.isAlreadyPaid(group);
    if (owned) {
      await markGroupAlreadyOwned(db, deps, group.id, { matched: owned.matched });
      summary.closedAlreadyOwned += 1;
      continue;
    }

    // Internal test addresses (e.g. admin@digitalskillx.com) never receive
    // the sequence: close the group, auditable, payment status untouched.
    // This also sweeps up test groups created before the exclusion existed.
    if (isExcludedRecoveryEmail(group.customer_email)) {
      await markGroupTestAddress(db, deps, group.id);
      summary.closedTestAddress += 1;
      continue;
    }

    // USD (Bachs) sending gate: ingestion/suppression/scheduling run,
    // but no USD recovery email sends until the owner approves the
    // draft copy and flips BACHS_RECOVERY_SENDING_ENABLED. Paid and
    // already-owned groups above still close while the gate is off.
    if (group.provider === "bachs" && !deps.config.bachsSendingEnabled) {
      await updateGroup(db, group.id, { next_message_at: iso(now + 24 * 3_600_000) }, now);
      summary.postponed += 1;
      continue;
    }

    if (group.recovery_status === "completed") {
      await updateGroup(db, group.id, { is_open: false, payment_status: "expired", closed_at: iso(now), next_message_at: null }, now);
      await event(db, group.id, "expired");
      summary.expired += 1;
      continue;
    }

    if (!["failed", "abandoned"].includes(group.payment_status)) {
      // pending, processing, awaiting_payment, bank_transfer_pending, reversed: no failure email.
      const pause = group.payment_status === "bank_transfer_pending" || group.payment_status === "reversed";
      await updateGroup(db, group.id, { next_message_at: pause ? null : iso(now + 15 * 60_000) }, now);
      summary.postponed += 1;
      continue;
    }
    if (await hasActiveAttempt(db, group.id, now)) {
      await updateGroup(db, group.id, { next_message_at: iso(now + 15 * 60_000) }, now);
      summary.postponed += 1;
      continue;
    }

    const suppressed = await isSuppressed(db, group.customer_email);
    if (suppressed || !isValidRecoveryEmail(group.customer_email)) {
      await updateGroup(
        db,
        group.id,
        {
          recovery_status: suppressed === "opt_out" ? "opted_out" : suppressed ? "suppressed" : "no_email",
          next_message_at: null,
        },
        now,
      );
      summary.suppressed += 1;
      continue;
    }

    const windowAt = clampToSendWindow(now, sendWindowFor(group, deps.config));
    if (windowAt > now) {
      await updateGroup(db, group.id, { next_message_at: iso(windowAt) }, now);
      summary.postponed += 1;
      continue;
    }

    // USD daily cap (BACHS_RECOVERY_DAILY_CAP, default 50/Lagos day).
    // Nigerian sending is never capped by this.
    if (group.provider === "bachs") {
      if (bachsSentToday === null) bachsSentToday = await countBachsSentToday(db, now);
      if (bachsSentToday >= deps.config.bachsDailyCap) {
        await updateGroup(db, group.id, { next_message_at: iso(nextBachsWindowStart(now, deps.config)) }, now);
        summary.capped += 1;
        summary.postponed += 1;
        continue;
      }
    }

    const step = nextStep(group);
    if (!step) {
      await updateGroup(db, group.id, { recovery_status: "completed", next_message_at: iso(now + deps.config.expireAfterFinalMs) }, now);
      continue;
    }
    const outcome = await deliver(db, deps, group, step, 0);
    if (outcome === "sent") {
      summary.sent += 1;
      if (group.provider === "bachs" && bachsSentToday !== null) bachsSentToday += 1;
    }
    else if (outcome === "failed") summary.failed += 1;
    // Steady queue pacing: never burst Resend, however big the backlog.
    if (outcome !== "skipped" && deps.config.sendPacingMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, deps.config.sendPacingMs));
    }
  }
  return { ok: true as const, ...summary };
}

/* ------------------------------------------------------------------------ */
/* Customer links                                                            */
/* ------------------------------------------------------------------------ */

export type RetryResult =
  | { kind: "redirect"; url: string }
  | { kind: "already_paid"; courseId: string | null }
  | { kind: "error"; code: "not_found" | "unavailable" | "init_failed" | "closed" };

export async function createRetryCheckout(db: Db, deps: RecoveryDeps, token: string): Promise<RetryResult> {
  const now = deps.now();
  if (!token || token.length < 16) return { kind: "error", code: "not_found" };
  const { data } = await db.from("payment_recovery_groups").select("*").eq("retry_token", token).maybeSingle();
  const group = data as Group | null;
  if (!group) return { kind: "error", code: "not_found" };
  if (PAID_STATUSES.has(group.payment_status)) return { kind: "already_paid", courseId: group.course_id };
  if (!group.is_open) return { kind: "error", code: "closed" };
  const owned = await deps.isAlreadyPaid(group);
  if (owned) {
    await markGroupAlreadyOwned(db, deps, group.id, { matched: owned.matched });
    return { kind: "already_paid", courseId: group.course_id };
  }
  if (group.provider === "bachs") {
    // USD retry target is the Bachs payment link itself — never the
    // NGN catalog/Paystack path.
    const url = group.product_context?.payment_link_url;
    if (typeof url === "string" && url.startsWith("https://checkout.bachs.io/")) {
      await event(db, group.id, "retry_started", { provider: "bachs" });
      return { kind: "redirect", url };
    }
    return { kind: "error", code: "unavailable" };
  }
  const product = await deps.loadProduct(group);
  if (!product || !product.available || !Number.isInteger(product.priceKobo) || !(product.priceKobo > 0)) {
    // The catalog could not resolve this order's product as purchasable
    // (a legacy group, or a course whose native-catalog availability flags
    // differ — these orders came through the Paystack Payment Page, which
    // never consults those flags). Never dead-end a valid email link on an
    // error page: send the buyer to the product page, where they can pay,
    // and leave an audit event. The price invariant is untouched — whenever
    // the catalog resolves, the charge still comes from the catalog row.
    if (group.course_id) {
      await event(db, group.id, "retry_product_fallback", { course_id: group.course_id });
      return { kind: "redirect", url: `${deps.siteUrl}/course/${group.course_id}` };
    }
    return { kind: "error", code: "unavailable" };
  }

  const reference = deps.newReference();
  // Always re-read the current server-side price. The token never carries a price,
  // and a stored order row can never lower or raise the amount sent to Paystack.
  const externalKey = String(group.product_context?.external_product_key ?? "");
  const amountKobo =
    externalKey === "ai-ads-masterclass-profit-kit" || externalKey === "ai-ads-automation-masterclass"
      ? group.amount_kobo
      : product.priceKobo;
  const fresh: Group = {
    ...group,
    product_title: product.title || group.product_title,
    amount_kobo: amountKobo,
  };
  try {
    await deps.createPendingTransaction({ reference, group: fresh, amountKobo });
  } catch {
    return { kind: "error", code: "init_failed" };
  }
  await registerCheckoutAttempt(db, deps, {
    reference,
    email: group.customer_email,
    courseId: group.course_id,
    productType: group.product_type,
    productId: group.product_id,
    productContext: group.product_context,
    productTitle: product.title || group.product_title,
    amountKobo,
    currency: group.currency,
    source: "retry",
    groupId: group.id,
  });
  await event(db, group.id, "retry_started", { reference });
  try {
    const init = await deps.initializePaystack({ reference, group: fresh, amountKobo });
    return { kind: "redirect", url: init.authorizationUrl };
  } catch (err) {
    await db
      .from("payment_recovery_attempts")
      .update({ status: "expired", gateway_response: "initialize_failed", updated_at: iso(now) })
      .eq("reference", reference);
    await event(db, group.id, "retry_failed", { reference, error: err instanceof Error ? err.message.slice(0, 200) : "error" });
    return { kind: "error", code: "init_failed" };
  }
}

export async function optOut(db: Db, deps: RecoveryDeps, token: string) {
  const now = deps.now();
  if (!token || token.length < 16) return { ok: false };
  const { data } = await db.from("payment_recovery_groups").select("*").eq("retry_token", token).maybeSingle();
  const group = data as Group | null;
  if (!group) return { ok: false };
  const ins = await db
    .from("payment_recovery_suppressions")
    .insert({ email: group.customer_email, reason: "opt_out", detail: `group ${group.id}` });
  void ins;
  if (group.is_open && !PAID_STATUSES.has(group.payment_status)) {
    await updateGroup(db, group.id, { recovery_status: "opted_out", next_message_at: null }, now);
  }
  await event(db, group.id, "opted_out");
  return { ok: true };
}

/* ------------------------------------------------------------------------ */
/* Resend delivery events                                                    */
/* ------------------------------------------------------------------------ */

const STATUS_RANK: Record<string, number> = {
  sending: 0,
  sent: 1,
  delivery_delayed: 2,
  delivered: 3,
  failed: 4,
  suppressed: 4,
  bounced: 5,
  complained: 6,
};

export async function handleResendEvent(
  db: Db,
  deps: RecoveryDeps,
  evt: { type: string; created_at?: string; data?: { email_id?: string; to?: string[] | string; bounce?: { type?: string; subType?: string; message?: string } } },
) {
  const now = deps.now();
  const resendId = evt.data?.email_id;
  if (!resendId) return { handled: false };
  const map: Record<string, string> = {
    "email.sent": "sent",
    "email.delivered": "delivered",
    "email.delivery_delayed": "delivery_delayed",
    "email.bounced": "bounced",
    "email.complained": "complained",
    "email.failed": "failed",
    "email.suppressed": "suppressed",
  };
  const status = map[evt.type];
  if (!status) return { handled: false };
  const { data: msg } = await db
    .from("payment_recovery_messages")
    .select("id, group_id, status, to_email")
    .eq("resend_id", resendId)
    .maybeSingle();
  if (!msg) return { handled: false };

  const patch: Record<string, unknown> = { last_event: evt.type, last_event_at: evt.created_at ?? iso(now), updated_at: iso(now) };
  if ((STATUS_RANK[status] ?? 0) >= (STATUS_RANK[msg.status] ?? 0)) patch.status = status;
  if (status === "bounced") {
    patch.bounce_type = evt.data?.bounce?.type ?? null;
    patch.error = evt.data?.bounce?.message?.slice(0, 300) ?? null;
  }
  await db.from("payment_recovery_messages").update(patch).eq("id", msg.id);

  const hard =
    status === "complained" ||
    status === "suppressed" ||
    (status === "bounced" && !/transient|temporary|soft/i.test(evt.data?.bounce?.type ?? ""));
  if (hard) {
    await db.from("payment_recovery_suppressions").insert({
      email: String(msg.to_email).toLowerCase(),
      reason: status === "complained" ? "complaint" : status === "suppressed" ? "resend_suppressed" : "hard_bounce",
      detail: evt.data?.bounce?.message?.slice(0, 300) ?? null,
    });
    // Global suppression too: no future recovery, agency/campaign,
    // access or broadcast email to this address from the app.
    await db.from("email_suppressions").insert({
      email: String(msg.to_email).toLowerCase(),
      reason: status === "complained" ? "complaint" : "bounce",
      source: "payment_recovery",
    });
    await updateGroup(db, msg.group_id, { recovery_status: "suppressed", next_message_at: null, last_email_status: status }, now);
  } else {
    await updateGroup(db, msg.group_id, { last_email_status: status }, now);
  }
  await event(db, msg.group_id, `email_${status}`, { resend_id: resendId });
  return { handled: true, status };
}

/* ------------------------------------------------------------------------ */
/* Admin actions                                                             */
/* ------------------------------------------------------------------------ */

export async function markBankTransferClaimed(db: Db, deps: RecoveryDeps, groupId: string, actorId: string | null, note?: string) {
  const group = await loadGroup(db, groupId);
  if (!group || !group.is_open || PAID_STATUSES.has(group.payment_status)) return { ok: false, error: "Order is not open." };
  await updateGroup(db, groupId, { payment_status: "bank_transfer_pending", next_message_at: null }, deps.now());
  await event(db, groupId, "bank_transfer_claimed", { note: note ?? null }, actorId);
  return { ok: true };
}

export async function confirmBankTransfer(
  db: Db,
  deps: RecoveryDeps,
  params: { groupId: string; receivedKobo: number; bankTransactionRef: string; notes?: string; actorId: string | null },
): Promise<{ ok: boolean; status?: "confirmed" | "investigating" | "already"; error?: string }> {
  const group = await loadGroup(db, params.groupId);
  if (!group) return { ok: false, error: "Order not found." };
  if (PAID_STATUSES.has(group.payment_status) && !group.is_open) return { ok: false, status: "already", error: "This order is already paid." };
  const bankRef = params.bankTransactionRef.trim();
  if (bankRef.length < 3) return { ok: false, error: "Enter the bank transaction reference you checked." };
  if (!Number.isInteger(params.receivedKobo) || params.receivedKobo <= 0) return { ok: false, error: "Enter the amount received." };

  if (params.receivedKobo !== group.amount_kobo) {
    await db.from("payment_recovery_bank_confirmations").insert({
      group_id: group.id,
      bank_reference: group.bank_reference,
      expected_amount_kobo: group.amount_kobo,
      received_amount_kobo: params.receivedKobo,
      bank_transaction_ref: bankRef,
      status: "investigating",
      notes: params.notes ?? null,
      admin_id: params.actorId,
    });
    await updateGroup(db, group.id, { payment_status: "bank_transfer_pending", next_message_at: null }, deps.now());
    await event(db, group.id, "bank_transfer_amount_mismatch", {
      expected_kobo: group.amount_kobo,
      received_kobo: params.receivedKobo,
    }, params.actorId);
    return { ok: false, status: "investigating", error: "Amount does not match. The transfer stays under investigation." };
  }

  const ins = await db.from("payment_recovery_bank_confirmations").insert({
    group_id: group.id,
    bank_reference: group.bank_reference,
    expected_amount_kobo: group.amount_kobo,
    received_amount_kobo: params.receivedKobo,
    bank_transaction_ref: bankRef,
    status: "confirmed",
    notes: params.notes ?? null,
    admin_id: params.actorId,
  });
  if (ins.error && !isDuplicate(ins.error)) return { ok: false, error: ins.error.message };
  if (!ins.error) await event(db, group.id, "bank_transfer_confirmed", { bank_transaction_ref: bankRef }, params.actorId);

  // Fulfil through the existing enrolment path. Idempotent on the bank reference, so a
  // retry after a partial failure completes without a second enrolment.
  const fulfil = await deps.fulfilBankTransfer(group);
  if (!fulfil.ok) return { ok: false, error: fulfil.error ?? "Enrolment did not complete. Try again." };
  await markGroupPaid(db, deps, group.id, {
    via: "bank_transfer",
    reference: group.bank_reference,
    amountKobo: group.amount_kobo,
    actorId: params.actorId,
  });
  return { ok: true, status: "confirmed" };
}

export async function rejectBankTransfer(
  db: Db,
  deps: RecoveryDeps,
  params: { groupId: string; notes: string; actorId: string | null },
) {
  const now = deps.now();
  const group = await loadGroup(db, params.groupId);
  if (!group || !group.is_open || PAID_STATUSES.has(group.payment_status)) return { ok: false, error: "Order is not open." };
  await db.from("payment_recovery_bank_confirmations").insert({
    group_id: group.id,
    bank_reference: group.bank_reference,
    expected_amount_kobo: group.amount_kobo,
    received_amount_kobo: 0,
    bank_transaction_ref: "rejected",
    status: "rejected",
    notes: params.notes,
    admin_id: params.actorId,
  });
  const back = group.failed_at ? "failed" : "abandoned";
  const resume = ["scheduled", "in_progress"].includes(group.recovery_status) ? iso(now + 60 * 60_000) : group.next_message_at;
  await updateGroup(db, group.id, { payment_status: back, next_message_at: resume }, now);
  await event(db, group.id, "bank_transfer_rejected", { notes: params.notes }, params.actorId);
  return { ok: true };
}

export async function sendManualRecoveryEmail(db: Db, deps: RecoveryDeps, groupId: string, actorId: string | null) {
  const now = deps.now();
  const group = await loadGroup(db, groupId);
  if (!group || !group.is_open || PAID_STATUSES.has(group.payment_status)) return { ok: false, error: "Order is not open." };
  if (group.provider === "bachs" && !deps.config.bachsSendingEnabled) {
    return { ok: false, error: "USD recovery sending is gated off pending copy approval (BACHS_RECOVERY_SENDING_ENABLED)." };
  }
  if (!["failed", "abandoned"].includes(group.payment_status)) {
    return { ok: false, error: "Only failed or abandoned orders can receive a recovery email." };
  }
  const owned = await deps.isAlreadyPaid(group);
  if (owned) {
    await markGroupAlreadyOwned(db, deps, group.id, { matched: owned.matched });
    return { ok: false, error: "Customer has already paid. Order closed." };
  }
  if (isExcludedRecoveryEmail(group.customer_email)) {
    await markGroupTestAddress(db, deps, group.id, { actorId });
    return { ok: false, error: "Test address excluded. Order closed." };
  }
  const suppressed = await isSuppressed(db, group.customer_email);
  if (suppressed) return { ok: false, error: `Address is suppressed (${suppressed}).` };
  if (group.last_email_at && now - Date.parse(group.last_email_at) < 12 * 3_600_000) {
    return { ok: false, error: "A recovery email went out in the last 12 hours." };
  }
  const { data: manual } = await db
    .from("payment_recovery_messages")
    .select("id")
    .eq("group_id", groupId)
    .eq("step", "manual");
  const seq = ((manual ?? []) as unknown[]).length + 1;
  if (seq > 3) return { ok: false, error: "Manual resend limit reached for this order." };
  const out = await deliver(db, deps, group, "manual", seq, actorId);
  return out === "sent" ? { ok: true } : { ok: false, error: "Email could not be sent. See the message log." };
}

/**
 * The dedicated admin test group: one open group for
 * RECOVERY_TEST_GROUP_EMAIL + the Masterclass, reused on every test send
 * (created once, then found by the same identity the open-group unique
 * index enforces). It exists only so the test email can carry a REAL
 * tokenised retry link: clicking it runs the exact createRetryCheckout
 * path a real abandoner gets. It is never scheduled — recovery_status
 * stays "none", next_message_at stays null, and no message rows are ever
 * created for it, so the scheduler can never email the sequence to it.
 *
 * The groups `source` CHECK only allows 'checkout' | 'historical' |
 * 'payment_page', so the row uses 'checkout' and is marked as the admin
 * test group via product_context.admin_test and an
 * `admin_test_group_created` event instead.
 */
async function ensureRecoveryTestGroup(db: Db, deps: RecoveryDeps): Promise<Group> {
  const find = () =>
    db
      .from("payment_recovery_groups")
      .select("*")
      .eq("customer_email", RECOVERY_TEST_GROUP_EMAIL)
      .eq("product_type", "course")
      .eq("product_id", RECOVERY_TEST_COURSE_ID)
      .eq("is_open", true)
      .maybeSingle();
  const existing = await find();
  if (existing.data) return existing.data as Group;

  const insert = await db
    .from("payment_recovery_groups")
    .insert({
      customer_email: RECOVERY_TEST_GROUP_EMAIL,
      customer_name: "Bamidele (admin test)",
      customer_phone: null,
      student_id: null,
      course_id: RECOVERY_TEST_COURSE_ID,
      product_type: "course",
      product_id: RECOVERY_TEST_COURSE_ID,
      product_context: { admin_test: true },
      product_title: "AI Ads Automation Masterclass",
      amount_kobo: 1_499_900,
      currency: "NGN",
      payment_status: "awaiting_payment",
      recovery_status: "none",
      source: "checkout",
      bank_reference: generateBankReference(deps.randomToken),
      retry_token: deps.randomToken(24),
      first_attempt_at: iso(deps.now()),
    })
    .select("*")
    .maybeSingle();
  if (!insert.error && insert.data) {
    const group = insert.data as Group;
    await event(db, group.id, "admin_test_group_created", {
      purpose: "Admin test-send group: carries a real tokenised retry link. Never scheduled (no message rows, recovery_status none).",
    });
    return group;
  }
  if (isDuplicate(insert.error)) {
    // Lost a race (or a bank-reference/token collision): the winner with
    // this identity is the group to reuse.
    const winner = await find();
    if (winner.data) return winner.data as Group;
  }
  throw new Error(insert.error?.message ?? "test_group_unavailable");
}

/**
 * Admin test send of one recovery email (Email 1 by default).
 * Hard-wired to the owner's own address (RECOVERY_TEST_RECIPIENT): there
 * is no caller-supplied recipient, and it refuses outright if the
 * configured recipient is ever changed away from the owner's address.
 * The email renders against the dedicated test group (see
 * ensureRecoveryTestGroup): its payment link is the /ai-ad/ recovery1
 * link, like a course Email 1, and its opt-out link is the
 * real tokenised URL for that group.
 */
export async function sendRecoveryTestEmail(db: Db, deps: RecoveryDeps, emailNumber = 1) {
  if (RECOVERY_TEST_RECIPIENT !== "bamzonline01@gmail.com") {
    return { ok: false as const, error: "Test recipient is not the owner's address. Refusing to send." };
  }
  let group: Group;
  try {
    group = await ensureRecoveryTestGroup(db, deps);
  } catch {
    return { ok: false as const, error: "The admin test group could not be prepared. Test email was not sent." };
  }
  const links = recoveryLinks(deps.siteUrl, group.retry_token);
  const n = Math.min(Math.max(Math.trunc(emailNumber) || 1, 1), RECOVERY_SEQUENCE.length);
  const email = renderRecoveryEmail({
    step: RECOVERY_SEQUENCE[n - 1].step,
    firstName: "Bamidele",
    productTitle: group.product_title,
    amountKobo: group.amount_kobo,
    bankReference: group.bank_reference,
    paymentUrl: recoveryPaymentUrl({
      amountKobo: group.amount_kobo,
      emailNumber: n,
      productTitle: group.product_title,
      productId: group.product_id,
      courseId: group.course_id,
      productContext: group.product_context,
    }),
    optOutUrl: links.optOutUrl,
    reason: "abandoned",
  });
  const today = new Date(deps.now()).toISOString().slice(0, 10);
  // Claim this test send: a double submit (or double click) inside the
  // same minute returns without sending a second copy.
  const claimId = `test-send:email${n}:${new Date(deps.now()).toISOString().slice(0, 16)}`;
  const claim = await db
    .from("payment_recovery_webhook_events")
    .insert({ id: claimId, provider: "admin_test", event_type: `test_email${n}` });
  if (claim.error) {
    if (/duplicate/i.test(claim.error.message ?? "") || claim.error.code === "23505") {
      return { ok: true, alreadySent: true };
    }
    return { ok: false, error: "Could not claim the test send. Try again in a minute." };
  }
  const result = await deps.sendEmail({
    to: RECOVERY_TEST_RECIPIENT,
    subject: email.subject,
    html: email.html,
    text: email.text,
    replyTo: "Bamzonline01@gmail.com",
    idempotencyKey: `payment-recovery/${claimId}`,
    tags: [
      { name: "category", value: "payment_recovery" },
      { name: "step", value: `test_email${n}` },
    ],
  });
  if (result.messageId) return { ok: true as const, messageId: result.messageId };
  return { ok: false as const, error: result.error ?? "Test email could not be sent." };
}

/**
 * Dedicated USD admin test group, mirroring ensureRecoveryTestGroup:
 * never scheduled (recovery_status "none", no message rows), exists so
 * USD test emails carry a real tokenised opt-out link. Identity is the
 * Bachs Masterclass product, distinct from the NGN test group.
 */
async function ensureUsdRecoveryTestGroup(db: Db, deps: RecoveryDeps): Promise<Group> {
  const find = () =>
    db
      .from("payment_recovery_groups")
      .select("*")
      .eq("customer_email", RECOVERY_TEST_GROUP_EMAIL)
      .eq("product_type", "course")
      .eq("product_id", "bachs:ai_ads_masterclass")
      .eq("is_open", true)
      .maybeSingle();
  const existing = await find();
  if (existing.data) return existing.data as Group;
  const insert = await db
    .from("payment_recovery_groups")
    .insert({
      customer_email: RECOVERY_TEST_GROUP_EMAIL,
      customer_name: "Bamidele (admin test)",
      customer_phone: null,
      student_id: null,
      course_id: RECOVERY_TEST_COURSE_ID,
      product_type: "course",
      product_id: "bachs:ai_ads_masterclass",
      product_context: {
        admin_test: true,
        provider: "bachs",
        payment_link_id: "pl_bf594131feb6",
        payment_link_url: "https://checkout.bachs.io/pay/pl_bf594131feb6",
      },
      product_title: "AI Ads Automation Masterclass",
      amount_kobo: 1999,
      currency: "USD",
      provider: "bachs",
      payment_status: "awaiting_payment",
      recovery_status: "none",
      source: "checkout",
      bank_reference: generateBankReference(deps.randomToken),
      retry_token: deps.randomToken(24),
      first_attempt_at: iso(deps.now()),
    })
    .select("*")
    .maybeSingle();
  if (!insert.error && insert.data) {
    const group = insert.data as Group;
    await event(db, group.id, "admin_test_group_created", {
      purpose: "USD admin test-send group. Never scheduled (no message rows, recovery_status none).",
    });
    return group;
  }
  if (isDuplicate(insert.error)) {
    const winner = await find();
    if (winner.data) return winner.data as Group;
  }
  throw new Error(insert.error?.message ?? "usd_test_group_unavailable");
}

/**
 * Admin test send of one USD recovery letter (any of the 15 steps).
 * Hard-wired to USD_RECOVERY_TEST_RECIPIENT (bamzonline1@gmail.com):
 * no caller-supplied recipient, refuses if the constant ever changes.
 * Renders the Masterclass letter at $19.99 with the real international
 * recovery landing-page CTA and a real tokenised opt-out link from the
 * USD test group.
 * Bypasses the sending gate on purpose: it is the pre-activation proof.
 */
export async function sendUsdRecoveryTestEmail(db: Db, deps: RecoveryDeps, step: string = "initial") {
  if (USD_RECOVERY_TEST_RECIPIENT !== "bamzonline1@gmail.com") {
    return { ok: false as const, error: "USD test recipient is not the owner's address. Refusing to send." };
  }
  const valid = USD_RECOVERY_SEQUENCE.some((s) => s.step === step);
  if (!valid) return { ok: false as const, error: `Unknown USD recovery step: ${step}` };
  let group: Group;
  try {
    group = await ensureUsdRecoveryTestGroup(db, deps);
  } catch {
    return { ok: false as const, error: "The USD admin test group could not be prepared. Test email was not sent." };
  }
  const links = recoveryLinks(deps.siteUrl, group.retry_token);
  const email = renderUsdRecoveryEmail({
    step: step as RecoveryStep,
    firstName: "Bamidele",
    productTitle: group.product_title,
    amountMinor: group.amount_kobo,
    paymentUrl: usdRecoveryCtaUrl(group),
    optOutUrl: links.optOutUrl,
  });
  const today = new Date(deps.now()).toISOString().slice(0, 10);
  // Claim this test send: a double submit (or double click) inside the
  // same minute returns without sending a second copy.
  const claimId = `test-send:usd-${step}:${new Date(deps.now()).toISOString().slice(0, 16)}`;
  const claim = await db
    .from("payment_recovery_webhook_events")
    .insert({ id: claimId, provider: "admin_test", event_type: `test_usd_${step}` });
  if (claim.error) {
    if (/duplicate/i.test(claim.error.message ?? "") || claim.error.code === "23505") {
      return { ok: true, alreadySent: true, step };
    }
    return { ok: false, error: "Could not claim the test send. Try again in a minute." };
  }
  const result = await deps.sendEmail({
    to: USD_RECOVERY_TEST_RECIPIENT,
    subject: email.subject,
    html: email.html,
    text: email.text,
    replyTo: "Bamzonline01@gmail.com",
    idempotencyKey: `payment-recovery/test-usd-${step}/${today}/${deps.now()}`,
    tags: [
      { name: "category", value: "payment_recovery" },
      { name: "step", value: `test_usd_${step}` },
    ],
  });
  if (result.messageId) return { ok: true as const, messageId: result.messageId, step };
  return { ok: false as const, error: result.error ?? "USD test email could not be sent." };
}

export async function addNote(db: Db, groupId: string, text: string, actorId: string | null) {
  const note = text.trim().slice(0, 2000);
  if (!note) return { ok: false };
  await event(db, groupId, "note", { text: note }, actorId);
  return { ok: true };
}

export async function verifyGroupNow(db: Db, deps: RecoveryDeps, groupId: string) {
  const now = deps.now();
  await db
    .from("payment_recovery_attempts")
    .update({ next_verify_at: iso(now) })
    .eq("group_id", groupId)
    .in("status", UNRESOLVED_ATTEMPT as unknown as string[]);
  return reconcileAttempts(db, deps);
}

/* ------------------------------------------------------------------------ */
/* Cron entry                                                                */
/* ------------------------------------------------------------------------ */

export async function runRecoveryCycle(db: Db, deps: RecoveryDeps) {
  const dedupe = await dedupeOpenGroups(db, deps);
  const reconcile = await reconcileAttempts(db, deps);
  const messages = await processDueMessages(db, deps);
  return { dedupe, reconcile, messages };
}
