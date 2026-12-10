/**
 * Bachs payment-link fulfilment (international USD funnel).
 *
 * Pure orchestration with injected side effects (same pattern as the
 * payment-recovery engine) so the whole path — signed webhook payload →
 * server-side verification → enrolment → access email → CAPI — is
 * certified offline. Production wiring lives in
 * lib/payments/bachs-external-server.ts.
 *
 * REFERENCE SCHEME: the transaction reference is the Bachs checkout id
 * (`chk_...`) verbatim. Both `collection.succeeded` and
 * `checkout.completed` carry it, so the pair dedupes naturally on the
 * unique reference, and the Meta CAPI event_id is the same value.
 * Payments with no checkout id (e.g. a virtual-account collection) use
 * the charge id (`ch_...`); an event with neither is held under
 * `bachs_evt_<event id>` so it is still recoverable.
 *
 * SAFETY DESIGN (no test payment is possible; the first real payload
 * comes from the first real customer):
 * - Product identity is fail-closed: exact Bachs product id (event
 *   `product_cart[]` and/or verified session `products[]`) or exact
 *   payment-link id. Amount alone never identifies a product.
 * - Money truth is the verified checkout session's BASE amount/currency
 *   (GET /v1/checkout-sessions/{id}), so adaptive-pricing collections in
 *   GHS/KES/etc. still verify against the USD catalog price. The webhook
 *   payload is never trusted for amount/currency/email where the API
 *   exposes them.
 * - Anything that cannot be confidently identified/verified — unknown
 *   or conflicting product, amount/currency mismatch, suspected unit
 *   mismatch (exactly 100x / 1-100x), missing email, missing course,
 *   verification unavailable — is HELD: a pending transaction row with
 *   fulfillment_status=attribution_required (or awaiting_course_publish),
 *   the full raw event payload, the verification response and a reason
 *   code in provider_data. Held rows surface in the admin purchase-email
 *   monitor's held list and are retried by its reconciliation cycle; a
 *   paid buyer is always recoverable from the held record alone. Held
 *   payments enrol nobody and fire no Purchase event.
 * - Idempotent on re-delivery (event-id dedupe on the row) and on the
 *   collection/completed pair (same reference). Access email is tracked
 *   as bachs_course_access; CAPI fires once per reference with the
 *   marker in provider_data.purchase_tracking_sent_at.
 */
import {
  bachsEventAlreadySeen,
  classifyBachsExternalAmount,
  extractBachsIdentity,
  parseBachsAmountMinor,
  type BachsEvent,
} from "./bachs-core";
import {
  bachsExternalProductByKey,
  identifyBachsExternalProduct,
  type BachsExternalProduct,
} from "./bachs-external-products";

export type BachsDb = { from(table: string): any };

/** Normalised verified checkout session (from GET /v1/checkout-sessions). */
export type BachsVerifiedSession = {
  checkoutId: string;
  status: string | null;
  paymentStatus: string | null;
  /** BASE (price) amount/currency — the catalog-price truth. */
  baseAmountMinor: number | null;
  baseCurrency: string | null;
  billingCurrency: string | null;
  productIds: string[];
  paymentLinkId: string | null;
  customerEmail: string | null;
  customerName: string | null;
  customerPhone: string | null;
  paymentId: string | null;
  /** Collected charge amount/currency (payment currency). */
  chargeAmountMinor: number | null;
  chargeCurrency: string | null;
  paymentMethod: string | null;
  reference: string | null;
  /** Raw API object, recorded on held rows for diagnosis. */
  raw: unknown;
};

export type BachsExternalDeps = {
  db: BachsDb;
  now: () => number;
  /** GET /v1/checkout-sessions/{id}; null when unreachable/not found. */
  verifySession: (checkoutId: string) => Promise<BachsVerifiedSession | null>;
  resolveStudent: (params: { email: string; fullName?: string | null }) => Promise<{
    studentId: string;
    email: string;
    fullName: string;
    isNewAccount: boolean;
    password?: string;
  }>;
  enroll: (params: {
    studentId: string;
    courseId: string;
    reference: string;
    buyerEmail?: string;
    buyerName?: string;
    skipCustomerEmails?: boolean;
    skipTransaction?: boolean;
    welcomePassword?: string;
  }) => Promise<unknown>;
  sendAccessEmail: (params: {
    studentId: string;
    email: string;
    firstName: string;
    courseId: string;
    courseTitle: string;
    isNewAccount: boolean;
    password?: string;
    reference: string;
  }) => Promise<{ sent: boolean; error?: string }>;
  trackPurchase: (ctx: {
    reference: string;
    customerEmail: string;
    customerName?: string | null;
    customerPhone?: string | null;
    assumeNigerianPhone: boolean;
    product: {
      key: string;
      title: string;
      expectedAmountNgn: number;
      valueMajor: number;
      currency: string;
      metaPixelId: string;
      successRedirectUrl: string;
    };
  }) => Promise<{ meta: "sent" | "skipped" | "failed" }>;
  log: (level: "info" | "warn" | "error", event: string, fields: Record<string, unknown>) => void;
};

export type BachsExternalResult =
  | {
      ok: true;
      reference: string;
      productKey: string;
      courseId: string;
      studentId: string;
      alreadyFulfilled?: boolean;
    }
  | { ok: true; reference: string; ignored: string }
  | {
      ok: false;
      reference: string;
      held: true;
      reason: string;
      /** True when a webhook retry could succeed (verification down). */
      retryable: boolean;
    };

export type BachsHeldReason =
  | "unknown_product"
  | "conflicting_product_identity"
  | "no_product_identity"
  | "unit_mismatch_suspected"
  | "amount_mismatch"
  | "currency_mismatch"
  | "amount_missing"
  | "missing_email"
  | "course_not_found"
  | "course_not_published"
  | "verification_unavailable"
  | "payment_not_final"
  | "fulfilment_error";

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isDuplicate(error: { code?: string; message?: string } | null | undefined): boolean {
  return Boolean(error && (error.code === "23505" || /duplicate|unique/i.test(error.message ?? "")));
}

function validEmail(email: string | null | undefined): email is string {
  return Boolean(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
}

export function bachsExternalReference(event: BachsEvent): string {
  if (event.checkoutId) return event.checkoutId;
  if (event.paymentId) return event.paymentId;
  return `bachs_evt_${event.id ?? "unknown"}`;
}

type TxRow = {
  id?: string;
  reference: string;
  status: string;
  student_id: string | null;
  course_id: string | null;
  amount: number;
  currency: string;
  provider?: string;
  provider_data: Record<string, unknown> | null;
};

async function loadTx(db: BachsDb, reference: string): Promise<TxRow | null> {
  const { data } = await db
    .from("transactions")
    .select("id, reference, status, student_id, course_id, amount, currency, provider, provider_data")
    .eq("reference", reference)
    .maybeSingle();
  return (data as TxRow | null) ?? null;
}

async function patchProviderData(
  db: BachsDb,
  reference: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const tx = await loadTx(db, reference);
  const prior = obj(tx?.provider_data);
  await db
    .from("transactions")
    .update({ provider_data: { ...prior, ...patch }, updated_at: new Date().toISOString() })
    .eq("reference", reference);
}

/**
 * Record (or refresh) a held payment. Never touches a success row.
 * The full raw event + verification response are stored so the payment
 * can be diagnosed and completed manually from this record alone.
 */
async function recordHeld(
  deps: BachsExternalDeps,
  params: {
    reference: string;
    event: BachsEvent;
    rawEvent: unknown;
    session: BachsVerifiedSession | null;
    reason: BachsHeldReason;
    product: BachsExternalProduct | null;
    amountMinor: number;
    currency: string;
  },
): Promise<void> {
  const existing = await loadTx(deps.db, params.reference);
  if (existing?.status === "success") return;
  const prior = obj(existing?.provider_data);
  const dedupe = bachsEventAlreadySeen(prior, params.event.id);
  const data: Record<string, unknown> = {
    ...prior,
    source: "bachs_payment_link",
    held: true,
    fulfillment_status:
      params.reason === "course_not_published" ? "awaiting_course_publish" : "attribution_required",
    fulfillment_error: params.reason,
    held_reason: params.reason,
    held_at: typeof prior.held_at === "string" ? prior.held_at : new Date(deps.now()).toISOString(),
    product_key: params.product?.key ?? prior.product_key ?? null,
    bachs_checkout_id: params.event.checkoutId ?? params.session?.checkoutId ?? null,
    bachs_payment_id: params.event.paymentId ?? params.session?.paymentId ?? null,
    bachs_product_ids: params.event.productIds,
    checkout_email: params.session?.customerEmail ?? params.event.customerEmail ?? null,
    raw_event: params.rawEvent,
    verification: params.session ? params.session.raw : null,
    bachs_webhook_event_ids: dedupe.nextIds,
  };
  if (existing) {
    await deps.db
      .from("transactions")
      .update({
        provider_data: data,
        course_id: existing.course_id ?? params.product?.courseId ?? null,
        updated_at: new Date(deps.now()).toISOString(),
      })
      .eq("reference", params.reference);
    return;
  }
  const { error } = await deps.db.from("transactions").insert({
    student_id: null,
    course_id: params.product?.courseId ?? null,
    amount: Math.max(1, Math.round(params.amountMinor)),
    currency: params.currency,
    provider: "bachs",
    reference: params.reference,
    status: "pending",
    provider_data: data,
  });
  if (error && !isDuplicate(error)) {
    deps.log("error", "held_record_failed", { reference: params.reference, error: error.message });
    throw new Error(error.message ?? "Could not record held Bachs payment.");
  }
}

/** Fire CAPI once per reference; marker in provider_data. Fail-open. */
async function trackOnce(
  deps: BachsExternalDeps,
  params: {
    reference: string;
    product: BachsExternalProduct;
    email: string;
    name: string | null;
    phone: string | null;
  },
): Promise<void> {
  const tx = await loadTx(deps.db, params.reference);
  const prior = obj(tx?.provider_data);
  if (typeof prior.purchase_tracking_sent_at === "string") return;
  try {
    const outcome = await deps.trackPurchase({
      reference: params.reference,
      customerEmail: params.email,
      customerName: params.name,
      customerPhone: params.phone,
      assumeNigerianPhone: false,
      product: {
        key: params.product.key,
        title: params.product.title,
        expectedAmountNgn: 0,
        valueMajor: params.product.expectedAmountMinor / 100,
        currency: "USD",
        metaPixelId: params.product.metaPixelId,
        successRedirectUrl: params.product.successUrl,
      },
    });
    if (outcome.meta === "sent") {
      await patchProviderData(deps.db, params.reference, {
        purchase_tracking_sent_at: new Date(deps.now()).toISOString(),
        purchase_tracking_channel: "bachs",
      });
    }
  } catch (err) {
    deps.log("warn", "capi_failed", {
      reference: params.reference,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function courseRow(
  db: BachsDb,
  courseId: string,
): Promise<{ id: string; title: string; visibility: string } | null> {
  const { data } = await db
    .from("courses")
    .select("id, title, visibility")
    .eq("id", courseId)
    .maybeSingle();
  return (data as { id: string; title: string; visibility: string } | null) ?? null;
}

async function enrollmentExists(db: BachsDb, studentId: string, courseId: string): Promise<boolean> {
  const { data } = await db
    .from("enrollments")
    .select("id")
    .eq("student_id", studentId)
    .eq("course_id", courseId)
    .maybeSingle();
  return Boolean(data);
}

/**
 * Fulfil one Bachs payment-link success event. `rawEvent` is the parsed
 * webhook envelope, stored verbatim on held rows.
 */
export async function fulfilBachsExternalPayment(
  deps: BachsExternalDeps,
  params: { event: BachsEvent; rawEvent: unknown },
): Promise<BachsExternalResult> {
  const { event } = params;
  const reference = bachsExternalReference(event);

  // Free / no-payment checkouts are not purchases.
  if (event.type === "checkout.completed" && event.paymentStatus === "no_payment_required") {
    return { ok: true, reference, ignored: "no_payment_required" };
  }
  // ACCEPTED collections are not final money yet; ask Bachs to retry.
  if (
    event.type === "collection.succeeded" &&
    event.status &&
    !["SUCCEEDED", "OVERPAID"].includes(event.status.toUpperCase())
  ) {
    await recordHeld(deps, {
      reference,
      event,
      rawEvent: params.rawEvent,
      session: null,
      reason: "payment_not_final",
      product: null,
      amountMinor: event.amountMinor ?? 1,
      currency: event.currency ?? "USD",
    });
    return { ok: false, reference, held: true, reason: "payment_not_final", retryable: true };
  }

  const existing = await loadTx(deps.db, reference);
  if (existing?.status === "success") {
    const dedupe = bachsEventAlreadySeen(existing.provider_data, event.id);
    if (!dedupe.seen) {
      await patchProviderData(deps.db, reference, {
        bachs_webhook_event_ids: dedupe.nextIds,
      });
    }
    const product = bachsExternalProductByKey(
      typeof obj(existing.provider_data).product_key === "string"
        ? (obj(existing.provider_data).product_key as string)
        : null,
    );
    const email =
      typeof obj(existing.provider_data).checkout_email === "string"
        ? (obj(existing.provider_data).checkout_email as string)
        : event.customerEmail;
    if (product && validEmail(email)) {
      await trackOnce(deps, { reference, product, email, name: event.customerName, phone: event.customerPhone });
    }
    return {
      ok: true,
      reference,
      productKey: product?.key ?? "unknown",
      courseId: existing.course_id ?? product?.courseId ?? "",
      studentId: existing.student_id ?? "",
      alreadyFulfilled: true,
    };
  }

  // Server-side verification: the session is money/identity truth.
  let session: BachsVerifiedSession | null = null;
  if (event.checkoutId) {
    session = await deps.verifySession(event.checkoutId).catch(() => null);
    if (!session) {
      await recordHeld(deps, {
        reference,
        event,
        rawEvent: params.rawEvent,
        session: null,
        reason: "verification_unavailable",
        product: null,
        amountMinor: event.amountMinor ?? 1,
        currency: event.currency ?? "USD",
      });
      deps.log("warn", "held_verification_unavailable", { reference, eventType: event.type });
      return { ok: false, reference, held: true, reason: "verification_unavailable", retryable: true };
    }
    const paid =
      session.paymentStatus === "succeeded" ||
      session.status === "completed" ||
      event.type === "collection.succeeded";
    if (!paid) {
      await recordHeld(deps, {
        reference,
        event,
        rawEvent: params.rawEvent,
        session,
        reason: "payment_not_final",
        product: null,
        amountMinor: session.baseAmountMinor ?? event.amountMinor ?? 1,
        currency: session.baseCurrency ?? event.currency ?? "USD",
      });
      return { ok: false, reference, held: true, reason: "payment_not_final", retryable: true };
    }
  }

  const productIds = [...new Set([...(session?.productIds ?? []), ...event.productIds])];
  const paymentLinkId = session?.paymentLinkId ?? event.paymentLinkId;
  const identification = identifyBachsExternalProduct({ productIds, paymentLinkId });
  if (!identification.product) {
    await recordHeld(deps, {
      reference,
      event,
      rawEvent: params.rawEvent,
      session,
      reason: identification.reason,
      product: null,
      amountMinor: session?.baseAmountMinor ?? event.amountMinor ?? 1,
      currency: session?.baseCurrency ?? event.currency ?? "USD",
    });
    deps.log("warn", "held_unidentified", { reference, reason: identification.reason, productIds });
    return { ok: false, reference, held: true, reason: identification.reason, retryable: false };
  }
  const product = identification.product;

  // Amount guard on the BASE price. Without a session (collection with
  // no checkout), fall back to the event amount/currency — an adaptive
  // local-currency collection then holds as currency_mismatch with the
  // settlement figures in the held record, never a guessed enrolment.
  const verifiedAmountMinor = session ? session.baseAmountMinor : event.amountMinor;
  const verifiedCurrency = session ? session.baseCurrency : event.currency;
  const verdict = classifyBachsExternalAmount({
    expectedAmountMinor: product.expectedAmountMinor,
    verifiedAmountMinor,
    verifiedCurrency,
  });
  if (!verdict.ok) {
    await recordHeld(deps, {
      reference,
      event,
      rawEvent: params.rawEvent,
      session,
      reason: verdict.reason,
      product,
      amountMinor: verifiedAmountMinor ?? product.expectedAmountMinor,
      currency: verifiedCurrency ?? "USD",
    });
    deps.log("warn", "held_amount_guard", {
      reference,
      reason: verdict.reason,
      productKey: product.key,
      verifiedAmountMinor,
      verifiedCurrency,
      expectedAmountMinor: product.expectedAmountMinor,
    });
    return { ok: false, reference, held: true, reason: verdict.reason, retryable: false };
  }

  const email = (session?.customerEmail ?? event.customerEmail ?? "").trim().toLowerCase();
  if (!validEmail(email)) {
    await recordHeld(deps, {
      reference,
      event,
      rawEvent: params.rawEvent,
      session,
      reason: "missing_email",
      product,
      amountMinor: product.expectedAmountMinor,
      currency: "USD",
    });
    return { ok: false, reference, held: true, reason: "missing_email", retryable: false };
  }
  const buyerName = session?.customerName ?? event.customerName;
  const buyerPhone = session?.customerPhone ?? event.customerPhone;

  const primaryCourse = await courseRow(deps.db, product.courseId);
  if (!primaryCourse) {
    await recordHeld(deps, {
      reference,
      event,
      rawEvent: params.rawEvent,
      session,
      reason: "course_not_found",
      product,
      amountMinor: product.expectedAmountMinor,
      currency: "USD",
    });
    return { ok: false, reference, held: true, reason: "course_not_found", retryable: false };
  }
  if (primaryCourse.visibility !== "published") {
    await recordHeld(deps, {
      reference,
      event,
      rawEvent: params.rawEvent,
      session,
      reason: "course_not_published",
      product,
      amountMinor: product.expectedAmountMinor,
      currency: "USD",
    });
    return { ok: false, reference, held: true, reason: "course_not_published", retryable: false };
  }

  // Create/claim the transaction row. Unique reference = race guard.
  const prior = obj(existing?.provider_data);
  const dedupe = bachsEventAlreadySeen(prior, event.id);
  const providerData: Record<string, unknown> = {
    ...prior,
    source: "bachs_payment_link",
    held: false,
    fulfillment_status: "payment_verified",
    held_reason: null,
    product_key: product.key,
    matched_by: identification.matchedBy,
    bachs_checkout_id: event.checkoutId ?? session?.checkoutId ?? null,
    bachs_payment_id: session?.paymentId ?? event.paymentId ?? null,
    bachs_product_ids: productIds,
    bachs_payment_link_id: paymentLinkId,
    checkout_email: email,
    billing_currency: session?.billingCurrency ?? null,
    charge_amount_minor: session?.chargeAmountMinor ?? event.amountMinor,
    charge_currency: session?.chargeCurrency ?? event.currency,
    settlement_amount_minor: event.settlementAmountMinor,
    settlement_currency: event.settlementCurrency,
    payment_method: session?.paymentMethod ?? null,
    commerce: {
      kind: product.additionalCourseIds.length > 0 ? "bundle" : "course",
      course_ids: [product.courseId, ...product.additionalCourseIds],
    },
    raw_event: params.rawEvent,
    verification: session ? session.raw : null,
    bachs_webhook_event_ids: dedupe.nextIds,
  };
  if (existing) {
    await deps.db
      .from("transactions")
      .update({
        course_id: product.courseId,
        amount: product.expectedAmountMinor,
        currency: "USD",
        provider_data: providerData,
        updated_at: new Date(deps.now()).toISOString(),
      })
      .eq("reference", reference)
      .eq("status", "pending");
  } else {
    const { error } = await deps.db.from("transactions").insert({
      student_id: null,
      course_id: product.courseId,
      amount: product.expectedAmountMinor,
      currency: "USD",
      provider: "bachs",
      reference,
      status: "pending",
      provider_data: providerData,
    });
    if (error && isDuplicate(error)) {
      // A concurrent delivery won the insert; re-read and let the
      // success/held state decide. Enrolment below is idempotent.
      const raced = await loadTx(deps.db, reference);
      if (raced?.status === "success") {
        return {
          ok: true,
          reference,
          productKey: product.key,
          courseId: product.courseId,
          studentId: raced.student_id ?? "",
          alreadyFulfilled: true,
        };
      }
    } else if (error) {
      throw new Error(error.message ?? "Could not create Bachs transaction.");
    }
  }

  let student: Awaited<ReturnType<BachsExternalDeps["resolveStudent"]>>;
  try {
    student = await deps.resolveStudent({ email, fullName: buyerName });
  } catch (err) {
    await recordHeld(deps, {
      reference,
      event,
      rawEvent: params.rawEvent,
      session,
      reason: "fulfilment_error",
      product,
      amountMinor: product.expectedAmountMinor,
      currency: "USD",
    });
    deps.log("error", "resolve_student_failed", {
      reference,
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, reference, held: true, reason: "fulfilment_error", retryable: true };
  }

  await deps.db
    .from("transactions")
    .update({ student_id: student.studentId, updated_at: new Date(deps.now()).toISOString() })
    .eq("reference", reference);

  const firstName = (student.fullName || buyerName || email).split(/\s+/)[0];
  try {
    await deps.enroll({
      studentId: student.studentId,
      courseId: product.courseId,
      reference,
      buyerEmail: email,
      buyerName: buyerName ?? undefined,
      // Dedicated bachs_course_access email below is the credential channel.
      skipCustomerEmails: true,
      welcomePassword: student.password,
    });
  } catch (err) {
    deps.log("error", "enroll_failed", {
      reference,
      courseId: product.courseId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, reference, held: true, reason: "fulfilment_error", retryable: true };
  }

  // Primary access email (tracked bachs_course_access). The logical
  // delivery record dedupes re-deliveries; failures never un-enrol.
  try {
    const emailResult = await deps.sendAccessEmail({
      studentId: student.studentId,
      email,
      firstName,
      courseId: product.courseId,
      courseTitle: primaryCourse.title,
      isNewAccount: student.isNewAccount,
      password: student.password,
      reference,
    });
    if (!emailResult.sent) {
      deps.log("warn", "access_email_failed", { reference, error: emailResult.error ?? "email_failed" });
    }
  } catch (err) {
    deps.log("warn", "access_email_failed", {
      reference,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Bundle add-ons: best-effort, exact ids only, Draft allowed (the
  // Profit Kit is Draft on purpose). Failures are recorded, never fatal.
  const additionalErrors: string[] = [];
  for (const courseId of product.additionalCourseIds) {
    try {
      const extra = await courseRow(deps.db, courseId);
      if (!extra || extra.id !== courseId) throw new Error(`Additional course ${courseId} not found.`);
      if (!(await enrollmentExists(deps.db, student.studentId, courseId))) {
        await deps.enroll({
          studentId: student.studentId,
          courseId,
          reference,
          buyerEmail: email,
          buyerName: buyerName ?? undefined,
          skipCustomerEmails: true,
          skipTransaction: true,
        });
      }
      const emailResult = await deps.sendAccessEmail({
        studentId: student.studentId,
        email,
        firstName,
        courseId,
        courseTitle: extra.title,
        isNewAccount: student.isNewAccount,
        password: student.password,
        reference,
      });
      if (!emailResult.sent) {
        deps.log("warn", "additional_email_failed", { reference, courseId, error: emailResult.error ?? "email_failed" });
      }
    } catch (err) {
      additionalErrors.push(`${courseId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (additionalErrors.length > 0) {
    await patchProviderData(deps.db, reference, { additional_course_errors: additionalErrors });
  }

  await patchProviderData(deps.db, reference, {
    fulfillment_status: "enrolled",
    access_email_sent_at: new Date(deps.now()).toISOString(),
  });
  await trackOnce(deps, { reference, product, email, name: buyerName, phone: buyerPhone });

  deps.log("info", "fulfilled", { reference, productKey: product.key, courseId: product.courseId });
  return {
    ok: true,
    reference,
    productKey: product.key,
    courseId: product.courseId,
    studentId: student.studentId,
  };
}

/**
 * Normalise a GET /v1/checkout-sessions/{id} response (documented
 * shape) into BachsVerifiedSession. Top-level amount/currency are the
 * BASE price; charge.amount/currency are what was collected.
 */
export function normalizeBachsSession(
  session: Record<string, unknown>,
): BachsVerifiedSession {
  const identity = extractBachsIdentity(session);
  const charge = obj(session.charge);
  return {
    checkoutId: identity.checkoutId ?? "",
    status: typeof session.status === "string" ? session.status : null,
    paymentStatus:
      typeof session.payment_status === "string" ? session.payment_status : null,
    baseAmountMinor: parseBachsAmountMinor(session.amount) ?? identity.amountMinor,
    baseCurrency:
      (typeof session.currency === "string" && session.currency.toUpperCase()) ||
      identity.currency,
    billingCurrency:
      typeof session.billing_currency === "string"
        ? session.billing_currency.toUpperCase()
        : null,
    productIds: identity.productIds,
    paymentLinkId: identity.paymentLinkId,
    customerEmail: identity.customerEmail,
    customerName: identity.customerName,
    customerPhone: identity.customerPhone,
    paymentId: identity.paymentId,
    chargeAmountMinor: parseBachsAmountMinor(charge.amount),
    chargeCurrency:
      typeof charge.currency === "string" ? charge.currency.toUpperCase() : null,
    paymentMethod:
      typeof session.payment_method === "string" ? session.payment_method : null,
    reference: identity.reference,
    raw: session,
  };
}
