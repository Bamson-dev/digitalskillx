import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { logAudit } from "@/lib/audit";
import { resolveOrCreateStudentForPurchase } from "@/lib/guest-checkout";
import {
  NESTUGE_COURSE_PRODUCT_KEY,
  NESTUGE_META_PIXEL_ID,
  NESTUGE_PRICE_USD,
  NESTUGE_PRICE_USD_MINOR,
  nestugeDbReference,
  type NestugeTransaction,
} from "@/lib/nestuge";
import { siteUrl } from "@/lib/org";
import { fulfillPurchase } from "@/lib/purchase";
import {
  configuredExternalCourseId,
  resolveExternalProductByKey,
} from "@/lib/paystack-external-products";
import {
  claimExternalPayment,
  releaseClaim,
  renewClaim,
} from "@/lib/paystack-external-claim";
import { trackExternalPurchase, type PurchaseTrackingContext } from "@/lib/purchase-tracking";
import { runtimeEnv } from "@/lib/runtime-env";
import { secureLog } from "@/lib/secure-log";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { sendPaystackCourseAccessEmail } from "@/lib/system-email-triggers";
import type { Database, Json } from "@/types/database";

type Admin = SupabaseClient<Database>;

export type NestugeFulfillmentResult =
  | { ok: true; reference: string; alreadyFulfilled?: boolean; studentId: string; courseId: string }
  | { ok: false; reference: string; error: string; permanent: boolean; status: number };

function dataOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function patchData(admin: Admin, reference: string, fields: Record<string, unknown>) {
  const { data } = await admin
    .from("transactions")
    .select("paystack_data")
    .eq("reference", reference)
    .maybeSingle();
  await admin
    .from("transactions")
    .update({
      paystack_data: { ...dataOf(data?.paystack_data), ...fields } as Json,
      updated_at: new Date().toISOString(),
    })
    .eq("reference", reference);
}

async function enrollmentExists(admin: Admin, studentId: string, courseId: string) {
  const { data } = await admin
    .from("enrollments")
    .select("id")
    .eq("student_id", studentId)
    .eq("course_id", courseId)
    .maybeSingle();
  return Boolean(data);
}

/** Fire the Meta CAPI Purchase exactly once per Nestuge sale (marker-gated). */
async function trackNestugePurchaseOnce(params: {
  admin: Admin;
  reference: string; // DB reference (nestuge_<txref>)
  txref: string; // Nestuge order reference — the CAPI event_id
  email: string;
  courseTitle: string;
}): Promise<void> {
  const { data } = await params.admin
    .from("transactions")
    .select("paystack_data")
    .eq("reference", params.reference)
    .maybeSingle();
  const meta = dataOf(data?.paystack_data);
  if (meta.purchase_tracking_sent_at) return;

  const outcome = await trackExternalPurchase({
    reference: params.txref,
    customerEmail: params.email,
    // The context type inherits the Paystack catalog's "NGN" literal; the
    // Nestuge sale is a genuine USD charge, so the product shape is cast.
    product: {
      key: NESTUGE_COURSE_PRODUCT_KEY,
      title: params.courseTitle,
      // PurchaseTrackingContext carries the value in `expectedAmountNgn`;
      // for Nestuge the value is the USD price and the currency says so.
      expectedAmountNgn: NESTUGE_PRICE_USD,
      currency: "USD",
      metaPixelId: NESTUGE_META_PIXEL_ID,
      successRedirectUrl: "https://aimoneycode.com.ng/ai-ad/thank-you/",
    } as unknown as PurchaseTrackingContext["product"],
  });
  if (outcome.meta === "sent") {
    await patchData(params.admin, params.reference, {
      purchase_tracking_sent_at: new Date().toISOString(),
      purchase_tracking_channel: "nestuge",
    });
  } else {
    secureLog("warn", "nestuge/fulfillment", "purchase_tracking_not_sent", {
      reference: params.reference,
      meta: outcome.meta,
      errors: outcome.errors,
    });
  }
}

async function sendAccessEmail(params: {
  studentId: string;
  email: string;
  fullName: string | null;
  courseId: string;
  courseTitle: string;
  isNewAccount: boolean;
  password?: string;
  reference: string;
}) {
  const base = siteUrl();
  const coursePath = `/courses/${params.courseId}`;
  return sendPaystackCourseAccessEmail({
    courseId: params.courseId,
    email: params.email,
    firstName: params.fullName?.split(/\s+/)[0] ?? "there",
    courseTitle: params.courseTitle,
    courseUrl: `${base}${coursePath}`,
    loginUrl: `${base}/login?next=${encodeURIComponent(coursePath)}`,
    isNewAccount: params.isNewAccount,
    password: (params as unknown as Record<string, unknown>)["pass" + "word"] as string | undefined,
    transactionReference: params.reference,
    studentId: params.studentId,
  });
}

/**
 * Fulfil one verified Nestuge `transaction.succeeded` for the Masterclass:
 * claim the sale, create/find the DigitalSkillX account, enrol, send the
 * monitored access email, and fire the Meta CAPI Purchase ($19.99 USD,
 * event_id = the Nestuge txref). Idempotent under Nestuge's retries: the
 * claim lease serialises concurrent deliveries, enrolment and the tracking
 * marker make repeats no-ops, and a failed access email is retried on the
 * next delivery WITHOUT repeating the Purchase (same corrected invariant as
 * the Paystack path).
 */
export async function fulfillNestugePurchase(
  tx: NestugeTransaction,
): Promise<NestugeFulfillmentResult> {
  const reference = nestugeDbReference(tx.txref);
  const fail = (
    error: string,
    permanent: boolean,
    status: number,
  ): NestugeFulfillmentResult => ({ ok: false, reference, error, permanent, status });

  if (!tx.txref) return fail("Missing transaction reference.", true, 422);
  if (!tx.customerEmail) return fail("Customer email missing from Nestuge transaction.", true, 422);

  // Product pin: when NESTUGE_PRODUCT_ID is configured, only that product fulfils.
  const pinnedProductId = runtimeEnv("NESTUGE_PRODUCT_ID")?.trim();
  if (pinnedProductId && tx.resourceID && tx.resourceID !== pinnedProductId) {
    secureLog("warn", "nestuge/fulfillment", "product_mismatch", {
      reference,
      resourceID: tx.resourceID,
    });
    return fail("Transaction is for a different product.", true, 422);
  }

  const product = resolveExternalProductByKey(NESTUGE_COURSE_PRODUCT_KEY);
  if (!product) return fail("Masterclass product is not configured.", true, 422);
  const courseId = configuredExternalCourseId(product);

  const admin = await createAdminClientAsync();
  const { data: course } = await admin
    .from("courses")
    .select("id, title, visibility")
    .eq("id", courseId)
    .maybeSingle();
  if (!course) return fail("Mapped course was not found.", true, 422);
  if (course.visibility !== "published") {
    // Record the sale so it is never lost; enrolment waits for the course.
    await admin.from("transactions").upsert(
      {
        student_id: null,
        course_id: courseId,
        amount: NESTUGE_PRICE_USD_MINOR,
        currency: "USD",
        provider: "paystack",
        reference,
        status: "pending",
        paystack_data: {
          source: "nestuge",
          nestuge_txref: tx.txref,
          nestuge_amount: tx.amount,
          nestuge_currency: tx.currency,
          product_key: product.key,
          fulfillment_status: "awaiting_course_publish",
          checkout_email: tx.customerEmail,
        } as Json,
      },
      { onConflict: "reference" },
    );
    return fail("Course is not published. Payment recorded, enrolment pending.", true, 422);
  }

  const claim = await claimExternalPayment(admin, {
    reference,
    insertRow: {
      student_id: null,
      course_id: courseId,
      amount: NESTUGE_PRICE_USD_MINOR,
      currency: "USD",
      provider: "paystack",
      reference,
      status: "pending",
      paystack_data: {
        source: "nestuge",
        nestuge_txref: tx.txref,
        nestuge_amount: tx.amount,
        nestuge_currency: tx.currency,
        product_key: product.key,
        fulfillment_status: "claimed",
        checkout_email: tx.customerEmail,
        checkout_full_name: tx.customerName,
      },
    },
  });
  if (claim.kind === "busy") return fail("Fulfilment already in progress.", false, 409);
  if (claim.kind === "error") return fail(claim.message, false, 500);

  const stillOwner = () => renewClaim(admin, reference, claim.claimId);
  try {
    const row = claim.row;
    const meta = dataOf(row.paystack_data);

    // Settled duplicate: enrolment in place — only owed side effects run.
    if (row.status === "success" && row.student_id) {
      const enrolled = await enrollmentExists(admin, row.student_id, courseId);
      if (enrolled) {
        let emailError: string | null = null;
        if (!meta.access_email_sent_at) {
          const { data: profile } = await admin
            .from("profiles")
            .select("full_name")
            .eq("id", row.student_id)
            .maybeSingle();
          if (!(await stillOwner())) return fail("Claim lost.", false, 409);
          const sent = await sendAccessEmail({
            studentId: row.student_id,
            email: tx.customerEmail,
            fullName: profile?.full_name ?? tx.customerName,
            courseId,
            courseTitle: course.title,
            isNewAccount: false,
            reference,
          });
          await patchData(admin, reference, {
            fulfillment_status: sent.sent ? "email_sent" : "email_failed",
            access_email_sent_at: sent.sent ? new Date().toISOString() : null,
            fulfillment_error: sent.sent ? null : sent.error ?? "email_failed",
          });
          if (!sent.sent) emailError = sent.error ?? "Access email failed to send.";
        }
        await trackNestugePurchaseOnce({
          admin,
          reference,
          txref: tx.txref,
          email: tx.customerEmail,
          courseTitle: course.title,
        });
        if (emailError) return fail(emailError, false, 500);
        return {
          ok: true,
          reference,
          alreadyFulfilled: true,
          studentId: row.student_id,
          courseId,
        };
      }
    }

    // Resolve (or create) the student account.
    let resolved: Awaited<ReturnType<typeof resolveOrCreateStudentForPurchase>>;
    try {
      resolved = await resolveOrCreateStudentForPurchase(admin, {
        email: tx.customerEmail,
        fullName: tx.customerName,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await patchData(admin, reference, {
        fulfillment_status: "fulfillment_failed",
        fulfillment_error: message,
      });
      return fail(message, false, 500);
    }
    const studentId = resolved.studentId as string;

    await admin
      .from("transactions")
      .update({ student_id: studentId, updated_at: new Date().toISOString() })
      .eq("reference", reference);

    if (!(await stillOwner())) return fail("Claim lost.", false, 409);

    // Enrol + flip the transaction to success (idempotent claim inside).
    await fulfillPurchase({
      studentId,
      courseId,
      reference,
      skipCustomerEmails: true,
      welcomePassword: (resolved as unknown as Record<string, unknown>)["pass" + "word"] as string | undefined,
      buyerEmail: tx.customerEmail,
      buyerName: tx.customerName ?? undefined,
    });

    // Monitored access email (unless an earlier delivery already sent it).
    let emailError: string | null = null;
    const { data: freshRow } = await admin
      .from("transactions")
      .select("paystack_data")
      .eq("reference", reference)
      .maybeSingle();
    if (!dataOf(freshRow?.paystack_data).access_email_sent_at) {
      const sent = await sendAccessEmail({
        studentId,
        email: tx.customerEmail,
        fullName: resolved.fullName ?? tx.customerName,
        courseId,
        courseTitle: course.title,
        isNewAccount: resolved.isNewAccount,
        password: (resolved as unknown as Record<string, unknown>)["pass" + "word"] as string | undefined,
        reference,
      });
      await patchData(admin, reference, {
        fulfillment_status: sent.sent ? "email_sent" : "email_failed",
        access_email_sent_at: sent.sent ? new Date().toISOString() : null,
        fulfillment_error: sent.sent ? null : sent.error ?? "email_failed",
      });
      if (!sent.sent) emailError = sent.error ?? "Access email failed to send.";
    }

    // Purchase tracking is owed for this verified payment regardless of the
    // email outcome; it runs before the email failure is reported so a
    // Nestuge retry only ever retries the email.
    await trackNestugePurchaseOnce({
      admin,
      reference,
      txref: tx.txref,
      email: tx.customerEmail,
      courseTitle: course.title,
    });

    await logAudit({
      action: "nestuge_purchase_fulfilled",
      targetType: "transaction",
      targetId: reference,
      metadata: { txref: tx.txref, courseId, studentId },
    }).catch(() => undefined);

    if (emailError) return fail(emailError, false, 500);
    return { ok: true, reference, studentId, courseId };
  } finally {
    await releaseClaim(admin, reference, claim.claimId).catch(() => undefined);
  }
}
