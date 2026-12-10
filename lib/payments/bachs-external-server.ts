import "server-only";
import type { DbClient } from "@/lib/db/client";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { resolveOrCreateStudentForPurchase } from "@/lib/guest-checkout";
import { fulfillPurchase } from "@/lib/purchase";
import { sendMagicLinkEmail } from "@/lib/auth-email";
import { siteUrl } from "@/lib/org";
import { secureLog } from "@/lib/secure-log";
import { alertBachsOwner } from "./bachs-alerts-server";
import { sendBachsCourseAccessEmail } from "@/lib/system-email-triggers";
import { trackExternalPurchase } from "@/lib/purchase-tracking";
import { getBachsCheckoutSession } from "@/lib/payments/bachs";
import { parseBachsEvent, type BachsEvent } from "@/lib/payments/bachs-core";
import {
  fulfilBachsExternalPayment,
  normalizeBachsSession,
  type BachsExternalDeps,
  type BachsExternalResult,
  type BachsVerifiedSession,
} from "@/lib/payments/bachs-external-fulfillment";

/**
 * Production wiring for Bachs payment-link fulfilment. The pure core in
 * bachs-external-fulfillment.ts holds all decisions; this file only
 * connects the real Bachs API, student resolution, enrolment, tracked
 * access email and CAPI.
 */

export async function verifyBachsSession(
  checkoutId: string,
): Promise<BachsVerifiedSession | null> {
  const session = await getBachsCheckoutSession(checkoutId);
  if (!session) return null;
  return normalizeBachsSession(session as Record<string, unknown>);
}

export function buildBachsExternalDeps(admin: DbClient): BachsExternalDeps {
  return {
    db: admin as BachsExternalDeps["db"],
    now: () => Date.now(),
    verifySession: verifyBachsSession,
    resolveStudent: (params) => resolveOrCreateStudentForPurchase(admin, params),
    enroll: (params) => fulfillPurchase(params),
    sendAccessEmail: async (params) => {
      const base = siteUrl();
      const coursePath = `/courses/${params.courseId}`;
      if (params.isNewAccount && !params.password) {
        void sendMagicLinkEmail(params.email, coursePath).catch((err) => {
          secureLog("warn", "bachs/external", "magic_link_failed", {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
      return sendBachsCourseAccessEmail({
        courseId: params.courseId,
        email: params.email,
        firstName: params.firstName,
        courseTitle: params.courseTitle,
        courseUrl: `${base}${coursePath}`,
        loginUrl: `${base}/login?next=${encodeURIComponent(coursePath)}`,
        isNewAccount: params.isNewAccount,
        password: params.password,
        transactionReference: params.reference,
        studentId: params.studentId,
      });
    },
    trackPurchase: (ctx) => trackExternalPurchase(ctx),
    log: (level, event, fields) => secureLog(level, "bachs/external", event, fields),
  };
}

export async function fulfilBachsExternalEvent(params: {
  event: BachsEvent;
  rawEvent: unknown;
  admin?: DbClient;
}): Promise<BachsExternalResult> {
  const admin = params.admin ?? (await createAdminClientAsync());
  return fulfilBachsExternalPayment(buildBachsExternalDeps(admin), params);
}

/**
 * Re-run fulfilment for a held Bachs payment from its stored raw event
 * (purchase-email reconciliation + admin repair). Re-verifies against
 * the Bachs API; fulfils only on conclusive evidence, exactly like the
 * webhook path.
 */
export async function refulfilBachsExternalByReference(
  reference: string,
  admin?: DbClient,
): Promise<{ ok: boolean; error?: string }> {
  const client = admin ?? (await createAdminClientAsync());
  const { data: tx } = await client
    .from("transactions")
    .select("reference, status, provider, provider_data")
    .eq("reference", reference)
    .maybeSingle();
  if (!tx) return { ok: false, error: "transaction_not_found" };
  if (tx.status === "success") return { ok: true };
  const providerData =
    tx.provider_data && typeof tx.provider_data === "object" && !Array.isArray(tx.provider_data)
      ? (tx.provider_data as Record<string, unknown>)
      : {};
  const rawEvent = providerData.raw_event;
  if (!rawEvent || typeof rawEvent !== "object") {
    return { ok: false, error: "held_record_missing_raw_event" };
  }
  const event = parseBachsEvent(JSON.stringify(rawEvent));
  if (!event || event.kind !== "success") {
    return { ok: false, error: "held_record_not_a_success_event" };
  }
  const result = await fulfilBachsExternalEvent({ event, rawEvent, admin: client });
  if (!result.ok) {
    await alertBachsOwner({
      kind: result.reason === "fulfilment_error" ? "enrolment_failure" : "held",
      reason: result.reason,
      reference: result.reference,
      customerEmail: event.customerEmail,
    });
  }
  return result.ok ? { ok: true } : { ok: false, error: result.reason };
}

/**
 * Fulfil a Bachs checkout by id alone (recovery verification found a
 * late payment on an expired checkout, or admin repair). Builds the
 * success event from the verified session; the core re-verifies.
 */
export async function fulfilBachsCheckoutById(
  checkoutId: string,
  admin?: DbClient,
): Promise<BachsExternalResult> {
  const session = await verifyBachsSession(checkoutId);
  const event: BachsEvent = {
    id: null,
    type: "checkout.completed",
    kind: "success",
    reference: session?.reference ?? null,
    checkoutId,
    paymentId: session?.paymentId ?? null,
    productIds: session?.productIds ?? [],
    paymentLinkId: session?.paymentLinkId ?? null,
    customerEmail: session?.customerEmail ?? null,
    customerName: session?.customerName ?? null,
    customerPhone: session?.customerPhone ?? null,
    amountMinor: session?.baseAmountMinor ?? null,
    currency: session?.baseCurrency ?? null,
    settlementAmountMinor: null,
    settlementCurrency: null,
    status: session?.status ?? null,
    paymentStatus: session?.paymentStatus ?? null,
    data: {},
  };
  const result = await fulfilBachsExternalEvent({
    event,
    rawEvent: { synthetic: "fulfil_by_checkout_id", checkout_id: checkoutId, session: session?.raw ?? null },
    admin,
  });
  if (!result.ok) {
    await alertBachsOwner({
      kind: result.reason === "fulfilment_error" ? "enrolment_failure" : "held",
      reason: result.reason,
      reference: result.reference,
      customerEmail: event.customerEmail,
    });
  }
  return result;
}
