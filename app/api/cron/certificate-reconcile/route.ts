import { NextResponse, type NextRequest } from "next/server";
import { verifyCronSecret } from "@/lib/cron-auth";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { secureLog } from "@/lib/secure-log";
import { isMissingRelationError } from "@/lib/schema-guard";
import { runCertificateReconcileServer } from "@/lib/certificate-reconcile-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Certificate reconciliation: issue missing certificates to system-judged
 * complete students on certificate-enabled courses and send exactly one
 * corrected, monitor-tracked notification per certificate whose original
 * email was never tracked as delivered.
 *
 * Dry-run by default; pass ?apply=1 to write/send.
 * Auth: Authorization: Bearer $CRON_SECRET.
 */
export async function GET(request: NextRequest) {
  const auth = verifyCronSecret(request);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  await bootstrapRuntimeSecrets();
  const apply = request.nextUrl.searchParams.get("apply") === "1";
  try {
    const report = await runCertificateReconcileServer({ apply });
    secureLog("info", "cron/certificate-reconcile", "done", {
      apply,
      created: report.created,
      emailed: report.emailed,
      unresolved: report.unresolved.length,
    } as unknown as Record<string, unknown>);
    return NextResponse.json({ ok: true, ...report });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isMissingRelationError(message)) {
      return NextResponse.json(
        { error: "Apply supabase/migrations/0061_purchase_email_certificate_type.sql first." },
        { status: 503 },
      );
    }
    secureLog("error", "cron/certificate-reconcile", "failed", { error: message.slice(0, 200) });
    return NextResponse.json({ error: "Certificate reconciliation failed." }, { status: 500 });
  }
}
