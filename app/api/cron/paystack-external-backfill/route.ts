import { NextResponse, type NextRequest } from "next/server";
import { verifyCronSecret } from "@/lib/cron-auth";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import {
  backfillRecentAiAppPayments,
  reconcileHeldExternalPayments,
} from "@/lib/paystack-external-refulfill";
import { secureLog } from "@/lib/secure-log";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { getAutoFixedAccessSummary24h, recordAccessAutoFix } from "@/lib/access-self-heal";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Scheduled recovery for Paystack Payment Page (₦14,999) purchases that missed
 * webhook fulfillment during outages or Paystack connectivity blips.
 *
 * Auth: Authorization: Bearer $CRON_SECRET
 * Query: ?limit=10&forceEmail=1
 */
export async function GET(request: NextRequest) {
  const auth = verifyCronSecret(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  await bootstrapRuntimeSecrets();

  const limitRaw = Number(request.nextUrl.searchParams.get("limit") ?? "8");
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 20) : 8;
  const forceEmail = request.nextUrl.searchParams.get("forceEmail") === "1";

  const result = await backfillRecentAiAppPayments({
    perPage: 100,
    maxScan: 1000,
    limit,
    forceEmail,
  });

  // Recorded payments that waited for a course to be published or for an interrupted run.
  const reconciled = await reconcileHeldExternalPayments({ limit });

  if (!result.ok) {
    secureLog("error", "cron/paystack-external-backfill", "failed", {
      error: result.error,
    });
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  }

  const newlyFulfilled = result.results.filter((row) => row.ok === true && row.alreadyFulfilled !== true);
  // Self-healing bookkeeping: record each auto-fix once, email owner per fix.
  const admin = await createAdminClientAsync();
  let autoFixed = 0;
  for (const row of newlyFulfilled) {
    if (await recordAccessAutoFix(admin, {
      reference: String(row.reference),
      productKey: (row.productKey as string) ?? null,
      courseId: (row.courseId as string) ?? null,
      studentId: (row.studentId as string) ?? null,
      buyerEmail: (row.email as string) ?? (row.customerEmail as string) ?? null,
    })) autoFixed += 1;
  }
  const autoFixedSummary = await getAutoFixedAccessSummary24h(admin).catch(() => null);
  const emailRepaired = result.results.filter((row) => row.ok === true);
  const failed = result.results.filter((row) => row.ok !== true);

  secureLog("info", "cron/paystack-external-backfill", "done", {
    scanned: result.scanned,
    matched: result.matchedAmount,
    newlyFulfilled: newlyFulfilled.length,
    autoFixed,
    autoFixedAccess24h: autoFixedSummary?.count ?? null,
    failed: failed.length,
  });

  return NextResponse.json({
    ok: true,
    scanned: result.scanned,
    matchedAmount: result.matchedAmount,
    newlyFulfilled: newlyFulfilled.length,
    autoFixed,
    autoFixedAccess24h: autoFixedSummary?.count ?? null,
    succeeded: emailRepaired.length,
    failed: failed.length,
    results: result.results,
    reconciled: reconciled.ok
      ? {
          fulfilled: reconciled.results.filter((row) => row.ok === true).length,
          failed: reconciled.results.filter((row) => row.ok !== true).length,
          stillDraft: reconciled.stillDraft,
          unattributed: reconciled.unattributed,
        }
      : { error: reconciled.error },
  });
}
