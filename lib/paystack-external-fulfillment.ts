import "server-only";
import type { DbClient } from "@/lib/db/client";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { logAudit } from "@/lib/audit";
import { resolveOrCreateStudentForPurchase } from "@/lib/guest-checkout";
import { generateStrongPassword } from "@/lib/admin-student-onboarding";
import { fulfillPurchase } from "@/lib/purchase";
import { sendMagicLinkEmail } from "@/lib/auth-email";
import { siteUrl } from "@/lib/org";
import { secureLog } from "@/lib/secure-log";
import {
  BUILD_SOFTWARE_WITH_AI_PRODUCT,
  classifyUnmatchedPaystackPayment,
  configuredExternalCourseId,
  identifyPaystackExternalProduct,
  readExternalPaystackData,
  resolveExternalProductByKey,
  amountAndCurrencyMatchProduct,
  unattributedAmountCandidates,
  type ExternalPaystackData,
  type ExternalFulfillmentStatus,
  type PaystackExternalProduct,
  type PaystackChargePayload,
  PAYSTACK_EXTERNAL_PRODUCTS,
} from "@/lib/paystack-external-products";
import {
  recordUnmatchedPaystackPayment,
  resolveUnmatchedPaystackPayment,
  sendUnmatchedOwnerAlert,
  type UnmatchedOwnerAlert,
} from "@/lib/paystack-unmatched-payments";
import { sendPaystackCourseAccessEmail } from "@/lib/system-email-triggers";
import { trackExternalPurchase } from "@/lib/purchase-tracking";
import { verifyTransaction, type VerifiedTransaction } from "@/lib/paystack";
import {
  claimExternalPayment,
  isDuplicateKeyError,
  releaseClaim,
  renewClaim,
  type ClaimedTransactionRow,
} from "@/lib/paystack-external-claim";
import type { Database, Json } from "@/types/database";

type Admin = DbClient;

export type LeadthurHandoffPayment = {
  productKey: string;
  amount: number;
  currency: string;
  status: string;
  customerEmail: string;
  customerPhone?: string | null;
  paidAt?: string | null;
  leadthurEventId?: string;
};

export type ExternalFulfillmentResult =
  | { handled: false }
  | {
      handled: true;
      ok: true;
      reference: string;
      alreadyFulfilled?: boolean;
      productKey: string;
      courseId: string;
      studentId: string;
    }
  | {
      /** Alert-only sale (e.g. Done-For-You Business): recorded + owner alerted, never enrolled. */
      handled: true;
      ok: true;
      reference: string;
      alreadyFulfilled?: boolean;
      productKey: string;
      alertOnly: true;
      courseId: null;
      studentId: null;
    }
  | {
      handled: true;
      ok: false;
      reference: string;
      error: string;
      permanent?: boolean;
      status: number;
      /** Recorded in unmatched_paystack_payments and owner-alerted. */
      unmatched?: boolean;
    };

function buyerNameFromCharge(data: PaystackChargePayload | null, verifiedCustomer?: VerifiedTransactionCustomer) {
  const first =
    data?.customer?.first_name?.trim() ||
    verifiedCustomer?.first_name?.trim() ||
    "";
  const last =
    data?.customer?.last_name?.trim() ||
    verifiedCustomer?.last_name?.trim() ||
    "";
  const combined = `${first} ${last}`.trim();
  return combined || null;
}

type VerifiedTransactionCustomer = {
  first_name?: string;
  last_name?: string;
  email?: string;
};

type CourseRow = { id: string; title: string; visibility: string };
type CourseLookupError = { message: string; code?: string; details?: string; hint?: string };

function describeLookupError(error: unknown): CourseLookupError {
  const e = (error ?? {}) as { message?: string; code?: string; details?: string; hint?: string; name?: string };
  return {
    message: e.message || e.name || String(error),
    code: e.code,
    details: e.details,
    hint: e.hint,
  };
}

/**
 * Finds the course for a product. A query failure is reported as an error, never as
 * "course not found", so a transient database failure stays retryable.
 */
async function resolveCourseForProduct(
  admin: Admin,
  productKey: string,
  courseId: string,
): Promise<{ course: CourseRow | null; error: CourseLookupError | null }> {
  try {
    const byId = await admin
      .from("courses")
      .select("id, title, visibility")
      .eq("id", courseId)
      .maybeSingle();
    if (byId.error) return { course: null, error: describeLookupError(byId.error) };
    if (byId.data) return { course: byId.data as CourseRow, error: null };

    const product =
      productKey === BUILD_SOFTWARE_WITH_AI_PRODUCT.key
        ? BUILD_SOFTWARE_WITH_AI_PRODUCT
        : PAYSTACK_EXTERNAL_PRODUCTS.find((row) => row.key === productKey);
    if (!product) return { course: null, error: null };

    for (const alias of product.titleAliases) {
      // limit(2) instead of maybeSingle: two courses with the same title must not read as "none".
      const byTitle = await admin
        .from("courses")
        .select("id, title, visibility")
        .ilike("title", alias)
        .limit(2);
      if (byTitle.error) return { course: null, error: describeLookupError(byTitle.error) };
      const rows = (byTitle.data ?? []) as CourseRow[];
      if (rows.length === 1) return { course: rows[0], error: null };
      if (rows.length > 1) {
        return {
          course: null,
          error: { message: `Course title "${alias}" matches more than one course.`, code: "ambiguous_title" },
        };
      }
    }
    return { course: null, error: null };
  } catch (err) {
    return { course: null, error: describeLookupError(err) };
  }
}

async function patchTransactionPaystackData(
  admin: Admin,
  reference: string,
  patch: Record<string, unknown>,
) {
  const { data: tx } = await admin
    .from("transactions")
    .select("paystack_data")
    .eq("reference", reference)
    .maybeSingle();
  const existing =
    tx?.paystack_data && typeof tx.paystack_data === "object"
      ? (tx.paystack_data as Record<string, unknown>)
      : {};
  await admin
    .from("transactions")
    .update({
      paystack_data: { ...existing, ...patch } as Json,
      updated_at: new Date().toISOString(),
    })
    .eq("reference", reference);
}

async function enrollmentExists(admin: Admin, studentId: string, courseId: string) {
  const { data } = await admin
    .from("enrollments")
    .select("id, created_at")
    .eq("student_id", studentId)
    .eq("course_id", courseId)
    .maybeSingle();
  return data;
}

async function sendAccessEmail(params: {
  studentId: string;
  email: string;
  firstName: string;
  courseId: string;
  courseTitle: string;
  isNewAccount: boolean;
  password?: string;
  skipMagicLink?: boolean;
  /** Paystack reference — keys the logical purchase-email delivery record. */
  reference?: string;
}) {
  const base = siteUrl();
  const coursePath = `/courses/${params.courseId}`;
  const courseUrl = `${base}${coursePath}`;
  // Relative `next` so login always accepts it (absolute next broke older emails).
  const loginUrl = `${base}/login?next=${encodeURIComponent(coursePath)}`;

  // Prefer password credentials. Magic links are a fallback only when no password
  // was issued (legacy new-account path without credentials).
  if (params.isNewAccount && !params.password && !params.skipMagicLink) {
    void sendMagicLinkEmail(params.email, `/courses/${params.courseId}`).catch((err) => {
      secureLog("warn", "paystack/external", "magic_link_failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  return sendPaystackCourseAccessEmail({
    courseId: params.courseId,
    email: params.email,
    firstName: params.firstName,
    courseTitle: params.courseTitle,
    courseUrl,
    loginUrl,
    isNewAccount: params.isNewAccount,
    password: params.password,
    transactionReference: params.reference,
    studentId: params.studentId,
  });
}

async function issueStudentLoginPassword(
  admin: Admin,
  studentId: string,
): Promise<string> {
  const password = generateStrongPassword();
  const { error } = await admin.auth.admin.updateUserById(studentId, {
    password,
    email_confirm: true,
  });
  if (error) throw new Error(error.message);
  return password;
}

/**
 * Bundle add-on courses (product.additionalCourseIds). Runs only after the primary
 * course is fully fulfilled, and is best-effort by design: a bundle add-on must
 * never fail, block or duplicate the primary fulfilment, and Meta Purchase tracking
 * stays with the primary flow (exactly once per payment).
 *
 * The primary flow's "course must be published" hold does NOT apply here. Bundle
 * components may be Draft / coming-soon on purpose (the AI Ads Profit Kit is), and
 * the enrolment is the buyer's entitlement; the course itself still gates its
 * content until it is published. Two implementation notes:
 * - fulfillPurchase performs no visibility check, so it enrols into a Draft course
 *   as-is. It is called with skipTransaction so the payment's transaction row keeps
 *   pointing at the primary course — an additional enrolment never re-claims it.
 * - Per-course state is independent: already owning one add-on neither marks the
 *   payment alreadyFulfilled nor skips the remaining add-ons. Enrolment failures
 *   are logged and recorded on the transaction (additional_course_errors) for
 *   operator follow-up instead of failing the payment; access-email failures are
 *   logged and never affect the result.
 */
async function enrollAdditionalCourses(args: {
  admin: Admin;
  deps: ExternalFulfillmentDeps;
  product: PaystackExternalProduct;
  studentId: string;
  reference: string;
  buyerEmail: string;
  buyerName: string | null;
  firstName: string;
  isNewAccount: boolean;
  loginPassword?: string;
  skipMagicLink?: boolean;
}): Promise<void> {
  const additionalCourseIds = args.product.additionalCourseIds ?? [];
  if (additionalCourseIds.length === 0) return;
  const errors: string[] = [];
  for (const courseId of additionalCourseIds) {
    try {
      if (courseId === args.product.defaultCourseId) continue;
      const lookup = await resolveCourseForProduct(args.admin, args.product.key, courseId);
      if (lookup.error) throw new Error(lookup.error.message);
      const extraCourse = lookup.course;
      // resolveCourseForProduct can fall back to title matching; an additional
      // course is granted only when the exact catalogued course ID resolves.
      if (!extraCourse || extraCourse.id !== courseId) {
        throw new Error(`Additional course ${courseId} was not found.`);
      }
      const existing = await enrollmentExists(args.admin, args.studentId, courseId);
      if (existing) continue;
      await args.deps.enroll({
        studentId: args.studentId,
        courseId,
        reference: args.reference,
        buyerEmail: args.buyerEmail,
        buyerName: args.buyerName ?? undefined,
        skipCustomerEmails: true,
        skipTransaction: true,
      });
      secureLog("info", "paystack/external", "additional_enrollment_created", {
        reference: args.reference,
        courseId,
        productKey: args.product.key,
      });
      if (args.buyerEmail) {
        try {
          const emailResult = await args.deps.sendAccessEmail({
            studentId: args.studentId,
            email: args.buyerEmail,
            firstName: args.firstName,
            courseId,
            courseTitle: extraCourse.title,
            isNewAccount: args.isNewAccount,
            password: args.loginPassword,
            skipMagicLink: args.skipMagicLink ?? false,
            reference: args.reference,
          });
          if (!emailResult.sent) {
            secureLog("warn", "paystack/external", "additional_email_failed", {
              reference: args.reference,
              courseId,
              error: emailResult.error ?? "email_failed",
            });
          }
        } catch (emailErr) {
          secureLog("warn", "paystack/external", "additional_email_failed", {
            reference: args.reference,
            courseId,
            error: emailErr instanceof Error ? emailErr.message : String(emailErr),
          });
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`${courseId}: ${message}`);
      secureLog("error", "paystack/external", "additional_enrollment_failed", {
        reference: args.reference,
        courseId,
        productKey: args.product.key,
        error: message,
      });
    }
  }
  if (errors.length > 0) {
    await patchTransactionPaystackData(args.admin, args.reference, {
      additional_course_errors: errors,
    }).catch(() => undefined);
  }
}


export type ExternalFulfillmentDeps = {
  verifyTransaction: typeof verifyTransaction;
  resolveStudent: typeof resolveOrCreateStudentForPurchase;
  enroll: typeof fulfillPurchase;
  sendAccessEmail: typeof sendAccessEmail;
  trackPurchase: typeof trackExternalPurchase;
  audit: typeof logAudit;
  alertOwner: UnmatchedOwnerAlert;
};

const defaultDeps: ExternalFulfillmentDeps = {
  verifyTransaction,
  resolveStudent: resolveOrCreateStudentForPurchase,
  enroll: fulfillPurchase,
  sendAccessEmail,
  trackPurchase: trackExternalPurchase,
  audit: logAudit,
  alertOwner: sendUnmatchedOwnerAlert,
};

type HeldStatus = "awaiting_course_publish" | "attribution_required";

/**
 * Persist a verified payment that cannot be fulfilled yet. The row stays `pending`, has no
 * student and never sends access. It keeps the Paystack reference so a later reconcile run can
 * re-verify and fulfil it. A row that is already `success` is never touched.
 */
async function recordHeldPayment(
  admin: Admin,
  params: {
    reference: string;
    courseId: string;
    amountKobo: number;
    currency: string;
    held: HeldStatus;
    reason: string;
    data: Record<string, unknown>;
  },
): Promise<{ ok: boolean; error?: string }> {
  const data: Record<string, unknown> = {
    ...params.data,
    fulfillment_status: params.held,
    fulfillment_error: params.reason,
    held_at: new Date().toISOString(),
  };
  const { error } = await admin.from("transactions").insert({
    student_id: null,
    course_id: params.courseId,
    amount: params.amountKobo,
    currency: params.currency,
    provider: "paystack" as const,
    reference: params.reference,
    status: "pending" as const,
    paystack_data: data as Json,
  });
  if (!error) return { ok: true };
  if (!isDuplicateKeyError(error)) return { ok: false, error: error.message };

  const { data: existing } = await admin
    .from("transactions")
    .select("status, paystack_data")
    .eq("reference", params.reference)
    .maybeSingle();
  if (!existing || existing.status === "success") return { ok: true };
  const prior =
    existing.paystack_data && typeof existing.paystack_data === "object"
      ? (existing.paystack_data as Record<string, unknown>)
      : {};
  const priorStatus = String(prior.fulfillment_status ?? "");
  if (priorStatus === "enrolled" || priorStatus === "email_sent") return { ok: true };
  await admin
    .from("transactions")
    .update({
      paystack_data: { ...prior, ...data, held_at: prior.held_at ?? data.held_at } as Json,
      updated_at: new Date().toISOString(),
    })
    .eq("reference", params.reference)
    .eq("status", "pending");
  return { ok: true };
}

function busyResult(reference: string): ExternalFulfillmentResult {
  return {
    handled: true,
    ok: false,
    reference,
    error: "Fulfillment for this payment is already in progress.",
    permanent: false,
    status: 503,
  };
}

/**
 * Fulfill Paystack Payment Page purchases (e.g. paystack.shop/pay/ai-app).
 *
 * Idempotency is atomic. The first caller to insert the unique transaction reference owns a
 * lease. Concurrent deliveries get a retryable 503 and perform no side effect. Only the lease
 * holder enrols, sends the access email and tracks the Purchase.
 *
 * Fulfilment requires: a Paystack-verified success (or a signed Leadthur handoff), a product
 * proven by evidence or by an operator attribution, and an exact amount and currency match.
 */
export async function fulfillPaystackExternalCharge(params: {
  reference: string;
  webhookEvent?: string;
  webhookData?: PaystackChargePayload | null;
  /** When set (admin recovery / signed webhook fallback), skip live Paystack verify. */
  verifiedOverride?: VerifiedTransaction | null;
  /** Resend access email even if access_email_sent_at is already set. */
  forceEmail?: boolean;
  /**
   * Always set a fresh login password and include it in the access email.
   * Used by admin Manual Track so recipients get platform credentials, not only a link.
   */
  issueLoginPassword?: boolean;
  handoffPayment?: LeadthurHandoffPayment;
  /**
   * Trusted internal product attribution (operator action or a product key this system
   * recorded earlier after evidence). The payment is still verified with Paystack and must
   * match the product price and currency exactly. Never populate this from a webhook body.
   */
  attributedProductKey?: string;
  admin?: Admin;
  skipPurchaseTracking?: boolean;
  deps?: Partial<ExternalFulfillmentDeps>;
}): Promise<ExternalFulfillmentResult> {
  const admin = params.admin ?? (await createAdminClientAsync());
  const deps: ExternalFulfillmentDeps = { ...defaultDeps, ...(params.deps ?? {}) };
  const reference = params.reference.trim();
  if (!reference) return { handled: false };

  const handoff = params.handoffPayment;
  const logSource = handoff ? "leadthur/handoff" : "paystack/external";

  secureLog("info", logSource, "payment_received", {
    reference,
    event: params.webhookEvent ?? "charge.success",
    source: handoff ? "leadthur-paystack-router" : "paystack",
  });

  let product: PaystackExternalProduct | null = null;
  let buyerEmail = "";
  let buyerPhone: string | null = null;
  let verifiedClientIp: string | null = null;
  let buyerName: string | null = null;
  let paystackSource: ExternalPaystackData["source"] = "paystack_payment_page";
  let verifiedAmount = 0;
  let verifiedCurrency = "NGN";

  if (handoff) {
    if (handoff.status !== "success") {
      secureLog("warn", logSource, "payment_rejected", {
        reference,
        reason: "not_success",
        status: handoff.status,
      });
      return {
        handled: true,
        ok: false,
        reference,
        error: `Payment status is ${handoff.status}.`,
        permanent: handoff.status === "failed",
        status: handoff.status === "failed" ? 200 : 422,
      };
    }

    product = resolveExternalProductByKey(handoff.productKey);
    if (!product) {
      secureLog("warn", logSource, "product_rejected", {
        reference,
        reason: "unknown_product_key",
        productKey: handoff.productKey,
      });
      return {
        handled: true,
        ok: false,
        reference,
        error: "Unknown product key.",
        permanent: true,
        status: 422,
      };
    }

    if (!amountAndCurrencyMatchProduct(handoff.amount, handoff.currency, product)) {
      secureLog("warn", logSource, "payment_rejected", {
        reference,
        reason: "amount_or_currency_mismatch",
        amount: handoff.amount,
        currency: handoff.currency,
      });
      return {
        handled: true,
        ok: false,
        reference,
        error: "Payment amount or currency does not match product.",
        permanent: true,
        status: 422,
      };
    }

    verifiedAmount = handoff.amount;
    verifiedCurrency = handoff.currency.toUpperCase();
    buyerEmail = handoff.customerEmail.trim().toLowerCase();
    buyerPhone = handoff.customerPhone?.trim() || null;
    paystackSource = "leadthur-paystack-router";
    secureLog("info", logSource, "payment_verified", {
      reference,
      productKey: product.key,
      eventId: handoff.leadthurEventId ?? null,
    });
  } else {
    const verified =
      params.verifiedOverride ?? (await deps.verifyTransaction(reference, admin));
    if (!verified) {
      secureLog("warn", logSource, "payment_rejected", {
        reference,
        reason: "verify_failed",
      });
      return {
        handled: true,
        ok: false,
        reference,
        error: "Transaction could not be verified.",
        permanent: false,
        status: 409,
      };
    }

    if (verified.reference && verified.reference !== reference) {
      secureLog("warn", logSource, "payment_rejected", {
        reference,
        reason: "reference_mismatch",
      });
      return {
        handled: true,
        ok: false,
        reference,
        error: "Verified transaction reference does not match.",
        permanent: true,
        status: 422,
      };
    }

    if (verified.status !== "success") {
      secureLog("warn", logSource, "payment_rejected", {
        reference,
        reason: "not_success",
        status: verified.status,
      });
      return {
        handled: true,
        ok: false,
        reference,
        error: `Payment status is ${verified.status}.`,
        permanent: verified.status === "failed",
        status: verified.status === "failed" ? 200 : 409,
      };
    }

    verifiedClientIp = (verified as { ip_address?: string | null }).ip_address ?? null;
    verifiedAmount = verified.amount;
    verifiedCurrency = String(verified.currency ?? "NGN").toUpperCase();
    buyerEmail =
      verified.metadata?.buyer_email?.trim().toLowerCase() ||
      verified.customer?.email?.trim().toLowerCase() ||
      params.webhookData?.customer?.email?.trim().toLowerCase() ||
      "";
    buyerName = buyerNameFromCharge(params.webhookData ?? null, verified.customer);
    buyerPhone =
      verified.customer?.phone?.trim() || params.webhookData?.customer?.phone?.trim() || null;

    if (params.attributedProductKey) {
      product = resolveExternalProductByKey(params.attributedProductKey);
      if (!product) {
        return {
          handled: true,
          ok: false,
          reference,
          error: "Unknown product key.",
          permanent: true,
          status: 422,
        };
      }
    } else {
      const identityInput = { verified, webhookData: params.webhookData ?? null };
      product = identifyPaystackExternalProduct(identityInput);
      if (!product) {
        const classification = classifyUnmatchedPaystackPayment(identityInput);
        if (!classification || classification.reason === "foreign_product") {
          // Another brand sharing this Paystack account: not ours to
          // fulfil, record or alert on.
          secureLog("info", logSource, "payment_rejected", {
            reference,
            reason: classification?.reason ?? "unknown_product",
            amount: verified.amount,
            currency: verified.currency,
          });
          return { handled: false };
        }
        // Verified money we cannot map: record it and alert the owner in
        // this same run, then let later runs retry matching. Never enrol
        // on a guess, and never drop it silently.
        const unmatched = await recordUnmatchedPaystackPayment(
          admin,
          {
            reference,
            status: "unmatched",
            reason: classification.reason,
            candidateProductKeys: classification.candidateProductKeys,
            namedProductKeys: classification.namedProductKeys,
            amountKobo: verifiedAmount,
            currency: verifiedCurrency,
            customerEmail: buyerEmail || null,
            pageSlug: classification.pageSlug,
            pageName: classification.pageName,
            paidAt: params.webhookData?.paid_at ?? null,
          },
          { alertOwner: deps.alertOwner },
        );
        const candidates = unattributedAmountCandidates(identityInput).filter(
          (candidate) => !candidate.alertOnly && candidate.defaultCourseId !== "",
        );
        if (candidates.length === 0) {
          secureLog("warn", logSource, "payment_unmatched", {
            reference,
            reason: classification.reason,
            recorded: unmatched.recorded,
            alerted: unmatched.alerted,
          });
          return {
            handled: true,
            ok: false,
            reference,
            error: unmatched.recorded
              ? "Payment recorded as unmatched. Owner alerted; matching will be retried."
              : "Payment could not be recorded as unmatched and will be retried.",
            permanent: unmatched.recorded,
            status: unmatched.recorded ? 422 : 500,
            unmatched: unmatched.recorded,
          };
        }
        // Paid, verified, but the payload names no product. Keep the money traceable and
        // wait for operator attribution. Never guess from the amount.
        const holdLookup = await resolveCourseForProduct(
          admin,
          candidates[0].key,
          configuredExternalCourseId(candidates[0]),
        );
        if (holdLookup.error) {
          secureLog("error", logSource, "course_lookup_failed", {
            reference,
            productKey: candidates[0].key,
            error: holdLookup.error.message,
            code: holdLookup.error.code ?? null,
          });
          return {
            handled: true,
            ok: false,
            reference,
            error: "Course lookup failed. The payment is safe and will be retried.",
            permanent: false,
            status: 503,
          };
        }
        const holdCourse = holdLookup.course;
        if (!holdCourse) {
          return {
            handled: true,
            ok: false,
            reference,
            error: "Payment recorded as unmatched. Candidate course was not found.",
            permanent: unmatched.recorded,
            status: unmatched.recorded ? 422 : 500,
            unmatched: unmatched.recorded,
          };
        }
        const held = await recordHeldPayment(admin, {
          reference,
          courseId: holdCourse.id,
          amountKobo: verifiedAmount,
          currency: verifiedCurrency,
          held: "attribution_required",
          reason: "product_not_confirmed",
          data: {
            source: "paystack_payment_page",
            product_key: "unattributed",
            payment_page: "",
            candidate_product_keys: candidates.map((row) => row.key),
            customer_email: buyerEmail || null,
            paystack_transaction_id: params.webhookData?.id ?? null,
            webhook_event: params.webhookEvent ?? "charge.success",
            paid_at: params.webhookData?.paid_at ?? null,
          },
        });
        secureLog("warn", logSource, "payment_held_unattributed", {
          reference,
          candidates: candidates.map((row) => row.key),
          recorded: held.ok,
          unmatchedRecorded: unmatched.recorded,
          alerted: unmatched.alerted,
        });
        return {
          handled: true,
          ok: false,
          reference,
          error: "Payment recorded. Product could not be confirmed from the payment.",
          permanent: held.ok && unmatched.recorded,
          status: held.ok && unmatched.recorded ? 422 : 500,
          unmatched: unmatched.recorded,
        };
      }
    }

    // Defense in depth: never fulfil a product at a price that was not paid.
    if (!amountAndCurrencyMatchProduct(verified.amount, verified.currency, product)) {
      secureLog("warn", logSource, "payment_rejected", {
        reference,
        reason: "amount_or_currency_mismatch",
        amount: verified.amount,
        currency: verified.currency,
        productKey: product.key,
      });
      return {
        handled: true,
        ok: false,
        reference,
        error: "Payment amount or currency does not match product.",
        permanent: true,
        status: 422,
      };
    }

    secureLog("info", logSource, "payment_verified", {
      reference,
      productKey: product.key,
      verifiedVia: params.verifiedOverride ? "override" : "paystack_api",
    });
  }

  if (product.alertOnly) {
    // Known sale, no course: record as no-enrolment and alert the owner
    // for manual fulfilment. No enrolment, access email or Purchase event.
    const recorded = await recordUnmatchedPaystackPayment(
      admin,
      {
        reference,
        status: "no_enrolment",
        reason: "alert_only_product",
        productKey: product.key,
        candidateProductKeys: [product.key],
        namedProductKeys: [product.key],
        amountKobo: verifiedAmount,
        currency: verifiedCurrency,
        customerEmail: buyerEmail || null,
        pageSlug: product.paymentPageSlug || null,
        pageName: product.title,
        paidAt: handoff?.paidAt ?? params.webhookData?.paid_at ?? null,
      },
      { alertOwner: deps.alertOwner },
    );
    if (!recorded.recorded) {
      return {
        handled: true,
        ok: false,
        reference,
        error: "Alert-only payment could not be recorded and will be retried.",
        permanent: false,
        status: 500,
      };
    }
    secureLog("warn", logSource, "payment_alert_only", {
      reference,
      productKey: product.key,
      alerted: recorded.alerted,
    });
    return {
      handled: true,
      ok: true,
      reference,
      productKey: product.key,
      alertOnly: true,
      courseId: null,
      studentId: null,
    };
  }

  const courseId = configuredExternalCourseId(product);
  const lookup = await resolveCourseForProduct(admin, product.key, courseId);
  if (lookup.error) {
    secureLog("error", "paystack/external", "course_lookup_failed", {
      reference,
      courseId,
      productKey: product.key,
      error: lookup.error.message,
      code: lookup.error.code ?? null,
      details: lookup.error.details ?? null,
      hint: lookup.error.hint ?? null,
    });
    return {
      handled: true,
      ok: false,
      reference,
      error: "Course lookup failed. The payment is safe and will be retried.",
      permanent: false,
      status: 503,
    };
  }
  const course = lookup.course;
  if (!course) {
    secureLog("error", "paystack/external", "fulfillment_failed", {
      reference,
      reason: "course_not_found",
      courseId,
      productKey: product.key,
    });
    return {
      handled: true,
      ok: false,
      reference,
      error: "Mapped course was not found.",
      permanent: true,
      status: 422,
    };
  }

  const baseData: Record<string, unknown> = {
    source: paystackSource,
    product_key: product.key,
    payment_page: product.paymentPageUrl,
    paystack_transaction_id: params.webhookData?.id ?? null,
    webhook_event: params.webhookEvent ?? "charge.success",
    paid_at: handoff?.paidAt ?? params.webhookData?.paid_at ?? new Date().toISOString(),
    customer_email: buyerEmail || null,
    leadthur_event_id: handoff?.leadthurEventId ?? null,
  };

  if (course.visibility !== "published") {
    // Draft course. Record the verified payment so it is never lost. Do not enrol, do not
    // email access and do not mark success. The reconcile job fulfils it after publish.
    const held = await recordHeldPayment(admin, {
      reference,
      courseId: course.id,
      amountKobo: product.expectedAmountKobo,
      currency: product.currency,
      held: "awaiting_course_publish",
      reason: "course_not_published",
      data: baseData,
    });
    secureLog("error", logSource, "payment_held_course_not_published", {
      reference,
      courseId: course.id,
      recorded: held.ok,
    });
    return {
      handled: true,
      ok: false,
      reference,
      error: held.ok
        ? "Course is not published. Payment recorded, enrolment pending."
        : "Course is not published and the payment could not be recorded.",
      permanent: held.ok,
      status: held.ok ? 422 : 500,
    };
  }

  // Cheap exit for a payment that is completely fulfilled. No claim, no side effect.
  const { data: settledTx } = await admin
    .from("transactions")
    .select("status, student_id, course_id, paystack_data")
    .eq("reference", reference)
    .maybeSingle();
  const settledMeta = readExternalPaystackData(settledTx?.paystack_data);
  if (
    settledTx?.status === "success" &&
    settledTx.student_id &&
    settledTx.course_id &&
    settledMeta?.access_email_sent_at &&
    (params.skipPurchaseTracking || settledMeta.purchase_tracking_sent_at) &&
    !params.forceEmail &&
    !params.issueLoginPassword &&
    (await enrollmentExists(admin, settledTx.student_id, settledTx.course_id))
  ) {
    secureLog("info", "paystack/external", "duplicate_payment", { reference });
    await resolveUnmatchedPaystackPayment(admin, reference);
    return {
      handled: true,
      ok: true,
      reference,
      alreadyFulfilled: true,
      productKey: product.key,
      courseId: settledTx.course_id,
      studentId: settledTx.student_id,
    };
  }

  // Atomic claim on the unique reference. Exactly one concurrent caller proceeds.
  const claim = await claimExternalPayment(admin, {
    reference,
    insertRow: {
      student_id: null,
      course_id: course.id,
      amount: product.expectedAmountKobo,
      currency: product.currency,
      provider: "paystack",
      reference,
      status: "pending",
      paystack_data: {
        ...baseData,
        fulfillment_status: "payment_verified" as ExternalFulfillmentStatus,
      },
    },
  });
  if (claim.kind === "busy") {
    secureLog("info", logSource, "fulfillment_busy", { reference });
    return busyResult(reference);
  }
  if (claim.kind === "error") {
    secureLog("error", "paystack/external", "fulfillment_failed", {
      reference,
      reason: "claim_failed",
      error: claim.message,
    });
    return {
      handled: true,
      ok: false,
      reference,
      error: claim.message,
      permanent: false,
      status: 500,
    };
  }

  try {
    return await runClaimedFulfillment({
      admin,
      deps,
      claimId: claim.claimId,
      existingTx: claim.row,
      params,
      reference,
      logSource,
      product,
      course,
      baseData,
      buyerEmail,
      buyerPhone,
      buyerName,
      verifiedClientIp,
      paystackSource,
    });
  } finally {
    await releaseClaim(admin, reference, claim.claimId).catch(() => undefined);
  }
}

type ClaimedRunInput = {
  admin: Admin;
  deps: ExternalFulfillmentDeps;
  claimId: string;
  existingTx: ClaimedTransactionRow;
  params: Parameters<typeof fulfillPaystackExternalCharge>[0];
  reference: string;
  logSource: string;
  product: PaystackExternalProduct;
  course: { id: string; title: string };
  baseData: Record<string, unknown>;
  buyerEmail: string;
  buyerPhone: string | null;
  buyerName: string | null;
  verifiedClientIp: string | null;
  paystackSource: ExternalPaystackData["source"];
};

async function runClaimedFulfillment(input: ClaimedRunInput): Promise<ExternalFulfillmentResult> {
  const { admin, deps, claimId, existingTx, params, reference, product, course, buyerEmail, buyerName } =
    input;
  const handoff = params.handoffPayment;
  const externalMeta = readExternalPaystackData(existingTx.paystack_data);

  const stillOwner = () => renewClaim(admin, reference, claimId);

  if (existingTx.status === "success" && existingTx.student_id && existingTx.course_id) {
    const enrolled = await enrollmentExists(admin, existingTx.student_id, existingTx.course_id);
    if (enrolled) {
      secureLog("info", "paystack/external", "duplicate_payment", { reference });
      const needsEmail =
        (!externalMeta?.access_email_sent_at || params.forceEmail || params.issueLoginPassword) &&
        buyerEmail;
      let duplicateEmailError: string | null = null;
      if (needsEmail) {
        const { data: profile } = await admin
          .from("profiles")
          .select("full_name")
          .eq("id", existingTx.student_id)
          .maybeSingle();
        let password: string | undefined;
        if (params.issueLoginPassword) {
          try {
            password = await issueStudentLoginPassword(admin, existingTx.student_id);
          } catch (err) {
            return {
              handled: true,
              ok: false,
              reference,
              error: err instanceof Error ? err.message : "Could not issue login password.",
              permanent: false,
              status: 500,
            };
          }
        }
        if (!(await stillOwner())) return busyResult(reference);
        const emailResult = await deps.sendAccessEmail({
          studentId: existingTx.student_id,
          email: buyerEmail,
          firstName: profile?.full_name?.split(/\s+/)[0] ?? "there",
          courseId: existingTx.course_id,
          courseTitle: course.title,
          isNewAccount: Boolean(password),
          password,
          skipMagicLink: true,
          reference,
        });
        await patchTransactionPaystackData(admin, reference, {
          fulfillment_status: emailResult.sent ? "email_sent" : "email_failed",
          access_email_sent_at: emailResult.sent ? new Date().toISOString() : null,
          fulfillment_error: emailResult.sent ? null : emailResult.error ?? "email_failed",
        });
        if (!emailResult.sent) {
          // Do not return yet: purchase tracking is owed for this verified
          // payment regardless of the email outcome. It runs below, then the
          // email failure is reported so Paystack retries the delivery.
          duplicateEmailError = emailResult.error ?? "Access email failed to send.";
        }
      }
      // Purchase tracking may still be owed from an earlier delivery.
      await trackPurchaseOnce({
        input,
        externalMeta: readExternalPaystackData(
          (
            await admin
              .from("transactions")
              .select("paystack_data")
              .eq("reference", reference)
              .maybeSingle()
          ).data?.paystack_data,
        ),
        stillOwner,
      });
      // Bundle add-ons are (re)checked on every settled delivery: if an earlier
      // run fulfilled the primary course but not an add-on, this completes it.
      await enrollAdditionalCourses({
        admin,
        deps,
        product,
        studentId: existingTx.student_id,
        reference,
        buyerEmail,
        buyerName,
        firstName: buyerName?.split(/\s+/)[0] || buyerEmail.split("@")[0] || "there",
        isNewAccount: false,
        skipMagicLink: true,
      });
      if (duplicateEmailError) {
        return {
          handled: true,
          ok: false,
          reference,
          error: duplicateEmailError,
          permanent: false,
          status: 500,
        };
      }
      await resolveUnmatchedPaystackPayment(admin, reference);
      return {
        handled: true,
        ok: true,
        reference,
        alreadyFulfilled: true,
        productKey: product.key,
        courseId: existingTx.course_id,
        studentId: existingTx.student_id,
      };
    }
  }

  if (!buyerEmail) {
    await patchTransactionPaystackData(admin, reference, {
      source: "paystack_payment_page",
      product_key: product.key,
      fulfillment_status: "fulfillment_failed",
      fulfillment_error: "missing_customer_email",
    });
    return {
      handled: true,
      ok: false,
      reference,
      error: "Customer email missing from verified transaction.",
      permanent: true,
      status: 422,
    };
  }

  let studentId: string | null = existingTx.student_id ?? null;
  let isNewAccount = false;
  let loginPassword: string | undefined;

  try {
    const resolved = await deps.resolveStudent(admin, {
      email: buyerEmail,
      fullName: buyerName,
    });
    studentId = resolved.studentId as string;
    isNewAccount = resolved.isNewAccount;
    loginPassword = resolved.password;
    if (params.issueLoginPassword) {
      // Manual track always emails a fresh password so the buyer can log in.
      loginPassword = await issueStudentLoginPassword(admin, studentId);
      isNewAccount = true;
    }
    secureLog("info", "paystack/external", isNewAccount ? "user_created" : "user_found", {
      reference,
      productKey: product.key,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    secureLog("error", "paystack/external", "fulfillment_failed", {
      reference,
      reason: "user_resolution_failed",
      error: message,
    });
    await patchTransactionPaystackData(admin, reference, {
      source: "paystack_payment_page",
      product_key: product.key,
      fulfillment_status: "fulfillment_failed",
      fulfillment_error: message,
    });
    return {
      handled: true,
      ok: false,
      reference,
      error: message,
      permanent: false,
      status: 500,
    };
  }

  const paystackData: Record<string, unknown> = {
    ...input.baseData,
    fulfillment_status: "payment_verified" as ExternalFulfillmentStatus,
    checkout_email: buyerEmail,
    checkout_full_name: buyerName,
    ...(params.webhookData ?? {}),
    // Keep ownership and identity fields out of reach of the webhook spread above.
    source: input.paystackSource,
    product_key: product.key,
  };

  await admin
    .from("transactions")
    .update({
      student_id: studentId,
      course_id: course.id,
      amount: product.expectedAmountKobo,
      currency: product.currency,
      paystack_data: {
        ...(existingTx.paystack_data as Record<string, unknown>),
        ...paystackData,
      } as Json,
      updated_at: new Date().toISOString(),
    })
    .eq("reference", reference);

  const priorEnrollment = studentId
    ? await enrollmentExists(admin, studentId, course.id)
    : null;
  if (priorEnrollment) {
    secureLog("info", "paystack/external", "duplicate_enrollment", { reference, courseId: course.id });
    await admin
      .from("transactions")
      .update({ status: "success", student_id: studentId, course_id: course.id })
      .eq("reference", reference);
    await patchTransactionPaystackData(admin, reference, { fulfillment_status: "enrolled" });
  }

  try {
    if (!priorEnrollment) {
      await deps.enroll({
        studentId,
        courseId: course.id,
        reference,
        buyerEmail,
        buyerName: buyerName ?? undefined,
        skipCustomerEmails: true,
      });
      secureLog("info", "paystack/external", "enrollment_created", {
        reference,
        courseId: course.id,
      });
      await patchTransactionPaystackData(admin, reference, { fulfillment_status: "enrolled" });
    }

    const firstName = buyerName?.split(/\s+/)[0] || buyerEmail.split("@")[0] || "there";
    let emailResult: { sent: boolean; error?: string | null } = { sent: true };
    if (!externalMeta?.access_email_sent_at || params.forceEmail || params.issueLoginPassword) {
      if (!(await stillOwner())) return busyResult(reference);
      emailResult = await deps.sendAccessEmail({
        studentId,
        email: buyerEmail,
        firstName,
        courseId: course.id,
        courseTitle: course.title,
        isNewAccount: isNewAccount || Boolean(loginPassword),
        password: loginPassword,
        skipMagicLink:
          Boolean(loginPassword) ||
          Boolean(params.issueLoginPassword) ||
          Boolean(params.verifiedOverride) ||
          Boolean(params.forceEmail),
        reference,
      });
    } else {
      secureLog("info", "paystack/external", "duplicate_email_skipped", { reference });
    }

    await patchTransactionPaystackData(admin, reference, {
      fulfillment_status: emailResult.sent ? "email_sent" : "email_failed",
      access_email_sent_at: emailResult.sent ? new Date().toISOString() : null,
      fulfillment_error: emailResult.sent ? null : emailResult.error ?? "email_failed",
    });

    if (emailResult.sent) {
      secureLog("info", "paystack/external", "email_sent", { reference });
    } else {
      secureLog("warn", "paystack/external", "email_failed", {
        reference,
        error: emailResult.error,
      });
    }

    // Purchase tracking follows the verified payment, never the email outcome:
    // a buyer whose access email failed still bought the course, and Meta must
    // see the conversion. trackPurchaseOnce is fail-open and records the send
    // only when Meta accepted it, so a later retry can still deliver it.
    await trackPurchaseOnce({ input, externalMeta, stillOwner });

    if (!emailResult.sent) {
      // Enrollment succeeded; ask Paystack to retry so access email is resent.
      return {
        handled: true,
        ok: false,
        reference,
        error: emailResult.error ?? "Access email failed to send.",
        permanent: false,
        status: 500,
      };
    }

    // Primary fulfilment is complete (enrolled, emailed, Purchase tracked once).
    // Grant any bundle add-on courses; failures there never fail this payment.
    await enrollAdditionalCourses({
      admin,
      deps,
      product,
      studentId: studentId as string,
      reference,
      buyerEmail,
      buyerName,
      firstName,
      isNewAccount: isNewAccount || Boolean(loginPassword),
      loginPassword,
      skipMagicLink:
        Boolean(loginPassword) ||
        Boolean(params.issueLoginPassword) ||
        Boolean(params.verifiedOverride) ||
        Boolean(params.forceEmail),
    });

    await deps.audit({
      action: "paystack_external_enrolled",
      targetType: "course",
      targetId: course.id,
      metadata: {
        reference,
        productKey: product.key,
        email: buyerEmail,
        amount: product.expectedAmountKobo,
        currency: product.currency,
        fulfillmentStatus: "email_sent",
        via: handoff ? "leadthur_handoff" : params.attributedProductKey ? "attributed" : "evidence",
      } as Json,
    });

    await resolveUnmatchedPaystackPayment(admin, reference);
    return {
      handled: true,
      ok: true,
      reference,
      alreadyFulfilled: Boolean(priorEnrollment),
      productKey: product.key,
      courseId: course.id,
      studentId: studentId as string,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    secureLog("error", "paystack/external", "fulfillment_failed", {
      reference,
      reason: "enrollment_failed",
      error: message,
    });
    await patchTransactionPaystackData(admin, reference, {
      fulfillment_status: "fulfillment_failed",
      fulfillment_error: message,
    });
    return {
      handled: true,
      ok: false,
      reference,
      error: message,
      permanent: false,
      status: 500,
    };
  }
}

/** Track the Purchase once. Only the claim holder reaches this. Meta also dedups on event_id. */
async function trackPurchaseOnce(args: {
  input: ClaimedRunInput;
  externalMeta: ExternalPaystackData | null;
  stillOwner: () => Promise<boolean>;
}) {
  const { input, externalMeta, stillOwner } = args;
  const { admin, deps, params, reference, product, buyerEmail } = input;
  if (params.skipPurchaseTracking || externalMeta?.purchase_tracking_sent_at) return;
  if (!(await stillOwner())) return;
  const tracking = await deps.trackPurchase({
    reference,
    customerEmail: buyerEmail,
    customerPhone: input.buyerPhone,
    clientIpAddress: input.verifiedClientIp,
    product,
  });
  // Record "sent" only when Meta accepted the event. A skipped (no token) or failed send
  // stays unmarked, so a later delivery of this payment retries it.
  if (tracking.meta === "sent") {
    await patchTransactionPaystackData(admin, reference, {
      purchase_tracking_sent_at: new Date().toISOString(),
    });
  } else {
    secureLog("warn", "paystack/external", "purchase_tracking_not_recorded", {
      reference,
      meta: tracking.meta,
    });
  }
}
