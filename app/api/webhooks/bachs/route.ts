import { NextResponse, type NextRequest } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { getBachsWebhookSecret } from "@/lib/env-bachs";
import { handleBachsWebhook } from "@/lib/payments/bachs-webhook-handler";
import {
  fulfilBachsExternalEvent,
  verifyBachsSession,
} from "@/lib/payments/bachs-external-server";
import { completePaidCheckout } from "@/lib/guest-checkout";
import { trackNativeCoursePurchase } from "@/lib/native-purchase-tracking";
import { registerBachsExpiredCheckout } from "@/lib/payment-recovery/bachs-expired";
import { buildRecoveryDeps } from "@/lib/payment-recovery/server";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { secureLog } from "@/lib/secure-log";
import { alertBachsOwner } from "@/lib/payments/bachs-alerts-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Bachs webhook endpoint — registered in the Bachs dashboard as
 * https://www.digitalskillx.com/api/webhooks/bachs ("silver-harbor").
 *
 * Events: checkout.completed + collection.succeeded (fulfilment),
 * checkout.expired (USD payment-recovery registration; subscribe in the
 * dashboard only after this code is deployed). All decisions live in
 * lib/payments/bachs-webhook-handler.ts (certified offline with signed
 * documented-shape payloads); this route only wires production deps.
 *
 * Native-checkout payments fulfil through completePaidCheckout;
 * payment-link payments through fail-closed external fulfilment —
 * anything unverifiable is held with the full payload, never dropped.
 */
export async function POST(request: NextRequest) {
  await bootstrapRuntimeSecrets();

  const limited = await rateLimitedResponse(request, "webhooks-bachs", 200);
  if (limited) return limited;

  const rawBody = await request.text();
  const admin = await createAdminClientAsync();

  const result = await handleBachsWebhook(
    {
      db: admin as { from(table: string): any },
      webhookSecret: await getBachsWebhookSecret(),
      completePaidCheckout: async (reference) => {
        const r = await completePaidCheckout(reference);
        return r.ok
          ? { ok: true as const, buyerEmail: "buyerEmail" in r ? r.buyerEmail : null }
          : {
              ok: false as const,
              error: "error" in r ? String(r.error) : "fulfilment_failed",
              status: "status" in r ? Number(r.status) : 500,
              permanent: "permanent" in r ? Boolean(r.permanent) : undefined,
            };
      },
      trackNativePurchase: (reference, customerEmail) =>
        trackNativeCoursePurchase({ admin, reference, customerEmail: customerEmail ?? null }),
      fulfilExternal: (params) => fulfilBachsExternalEvent({ ...params, admin }),
      registerExpired: async (params) => {
        const { db, deps } = await buildRecoveryDeps(admin);
        return registerBachsExpiredCheckout(
          {
            db,
            recoveryDeps: deps,
            verifySession: verifyBachsSession,
            isEnrolled: async (email, courseId) => {
              const { data: profile } = await admin
                .from("profiles")
                .select("id")
                .eq("email", email)
                .maybeSingle();
              if (!profile?.id) return false;
              const { data: enrollment } = await admin
                .from("enrollments")
                .select("id")
                .eq("student_id", profile.id)
                .eq("course_id", courseId)
                .maybeSingle();
              return Boolean(enrollment);
            },
            isCheckoutPaid: async (checkoutId) => {
              const { data } = await admin
                .from("transactions")
                .select("id")
                .eq("reference", checkoutId)
                .eq("status", "success")
                .maybeSingle();
              return Boolean(data);
            },
            log: (level, event, fields) => secureLog(level, "bachs/expired", event, fields),
          },
          params,
        );
      },
      alert: (input) => alertBachsOwner(input),
      log: (level, event, fields) => {
        secureLog(level, "webhooks/bachs", event, fields);
        if (level === "error") {
          Sentry.captureMessage(`Bachs webhook: ${event}`, { level: "error", extra: fields });
        }
      },
    },
    {
      rawBody,
      signatureV2Header: request.headers.get("x-bachs-signature-v2"),
      legacySignatureHeader: request.headers.get("x-bachs-signature"),
      timestampHeader: request.headers.get("x-bachs-timestamp"),
    },
  );

  return NextResponse.json(result.body, { status: result.status });
}
