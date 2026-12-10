/**
 * checkout.expired → USD payment-recovery registration.
 *
 * Pure orchestration with injected side effects. The expired event
 * carries no product field and no customer_details (docs.bachs.io), so
 * identity comes from verifying the checkout session server-side:
 * products[] for the catalog product, customer_details/customer for the
 * buyer. Fail-closed: no identifiable product or no email → logged, no
 * group. Already-enrolled buyers and already-paid checkouts are
 * suppressed at registration. Sending stays gated off in the engine
 * until the owner approves the USD copy.
 */
import type { BachsEvent } from "../payments/bachs-core";
import { identifyBachsExternalProduct } from "../payments/bachs-external-products";
import type { BachsVerifiedSession } from "../payments/bachs-external-fulfillment";
import { registerCheckoutAttempt, type Db, type RecoveryDeps } from "./engine";

export type BachsExpiredDeps = {
  db: Db;
  recoveryDeps: RecoveryDeps;
  verifySession: (checkoutId: string) => Promise<BachsVerifiedSession | null>;
  /** True when this email already owns the course (any gateway). */
  isEnrolled: (email: string, courseId: string) => Promise<boolean>;
  /** True when a successful transaction already exists for this checkout. */
  isCheckoutPaid: (checkoutId: string) => Promise<boolean>;
  log: (level: "info" | "warn" | "error", event: string, fields: Record<string, unknown>) => void;
};

export async function registerBachsExpiredCheckout(
  deps: BachsExpiredDeps,
  params: { event: BachsEvent; rawEvent: unknown },
): Promise<{ ok: boolean; retryable?: boolean; reason?: string; groupId?: string }> {
  const { event } = params;
  if (!event.checkoutId) {
    deps.log("warn", "expired_no_checkout_id", { eventId: event.id });
    return { ok: true, reason: "no_checkout_id" };
  }
  const session = await deps.verifySession(event.checkoutId).catch(() => null);
  if (!session) {
    deps.log("warn", "expired_verification_unavailable", { checkoutId: event.checkoutId });
    return { ok: false, retryable: true, reason: "verification_unavailable" };
  }
  // Expiry is not final: a late payment may have completed it.
  if (session.paymentStatus === "succeeded" || session.status === "completed") {
    return { ok: true, reason: "already_paid" };
  }
  if (await deps.isCheckoutPaid(event.checkoutId)) {
    return { ok: true, reason: "already_paid" };
  }

  const identification = identifyBachsExternalProduct({
    productIds: [...new Set([...session.productIds, ...event.productIds])],
    paymentLinkId: session.paymentLinkId ?? event.paymentLinkId,
  });
  if (!identification.product) {
    deps.log("warn", "expired_unidentifiable", {
      checkoutId: event.checkoutId,
      reason: identification.reason,
      productIds: session.productIds,
    });
    return { ok: true, reason: identification.reason };
  }
  const product = identification.product;
  const email = (session.customerEmail ?? event.customerEmail ?? "").trim().toLowerCase();
  if (!email) {
    deps.log("warn", "expired_missing_email", { checkoutId: event.checkoutId, productKey: product.key });
    return { ok: true, reason: "missing_email" };
  }
  if (await deps.isEnrolled(email, product.courseId)) {
    deps.log("info", "expired_already_enrolled", { checkoutId: event.checkoutId, productKey: product.key });
    return { ok: true, reason: "already_enrolled" };
  }

  const createdAt =
    typeof (session.raw as Record<string, unknown>)?.created_at === "string"
      ? ((session.raw as Record<string, unknown>).created_at as string)
      : null;
  const result = await registerCheckoutAttempt(deps.db, deps.recoveryDeps, {
    reference: event.checkoutId,
    email,
    fullName: session.customerName ?? event.customerName,
    phone: session.customerPhone ?? event.customerPhone,
    courseId: product.courseId,
    productType: "course",
    // Distinct from the NGN Masterclass group identity for the same
    // email+course: provider is also part of the dedupe identity.
    productId: `bachs:${product.key}`,
    productContext: {
      provider: "bachs",
      bachs_product_key: product.key,
      bachs_product_id: product.productId,
      payment_link_id: product.paymentLinkId,
      payment_link_url: product.paymentLinkUrl,
      additional_course_ids: product.additionalCourseIds,
    },
    productTitle: product.title,
    amountKobo: product.expectedAmountMinor,
    currency: "USD",
    source: "payment_page",
    provider: "bachs",
    attemptCreatedAt: createdAt,
    verifyImmediately: true,
  });
  if (!result.ok) {
    deps.log("warn", "expired_registration_failed", {
      checkoutId: event.checkoutId,
      reason: result.reason ?? "unknown",
    });
    return { ok: false, retryable: true, reason: result.reason ?? "registration_failed" };
  }
  deps.log("info", "expired_registered", {
    checkoutId: event.checkoutId,
    productKey: product.key,
    groupId: result.groupId,
  });
  return { ok: true, reason: "registered", groupId: result.groupId };
}
