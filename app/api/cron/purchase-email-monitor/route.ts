import { NextResponse, type NextRequest } from "next/server";
import { verifyCronSecret } from "@/lib/cron-auth";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { secureLog } from "@/lib/secure-log";
import { isMissingRelationError } from "@/lib/schema-guard";
import { buildPurchaseEmailDeps } from "@/lib/purchase-email/server";
import { runPurchaseEmailMonitor } from "@/lib/purchase-email/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Purchase email monitor cycle: send due retries (paced, claim-locked),
 * resolve accepted-but-unconfirmed deliveries against the Resend API, and
 * reconcile successful purchases against enrolments and email records.
 * Run every 30 minutes. Auth: Authorization: Bearer $CRON_SECRET.
 */
export async function GET(request: NextRequest) {
  const auth = verifyCronSecret(request);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  await bootstrapRuntimeSecrets();
  try {
    const { db, deps } = await buildPurchaseEmailDeps();
    const result = await runPurchaseEmailMonitor(db, deps);
    secureLog("info", "cron/purchase-email-monitor", "done", {
      retries: result.retries,
      stale: result.stale,
      reconcile: result.reconcile,
    } as unknown as Record<string, unknown>);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isMissingRelationError(message)) {
      return NextResponse.json(
        { error: "Apply supabase/migrations/0060_purchase_email_deliveries.sql first." },
        { status: 503 },
      );
    }
    secureLog("error", "cron/purchase-email-monitor", "failed", { error: message.slice(0, 200) });
    return NextResponse.json({ error: "Purchase email monitor cycle failed." }, { status: 500 });
  }
}
