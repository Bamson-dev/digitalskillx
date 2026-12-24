import { NextResponse, type NextRequest } from "next/server";
import { verifyCronSecret } from "@/lib/cron-auth";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { runFunnelEmails } from "@/lib/funnel/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Daily student funnel sales emails: post-purchase upsell (day 2, 3 over
 * 7 days), completion (3 over 7 days), comeback (no login 7 days, offer
 * 3 days later), launch announcement and reminder. Max one per student
 * per 2 days, stops on buy, opt-outs and suppressions honoured.
 * Auth: Bearer <CRON_SECRET>. Schedule once daily.
 */
export async function GET(request: NextRequest) {
  return POST(request);
}

export async function POST(request: NextRequest) {
  const auth = verifyCronSecret(request);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  await bootstrapRuntimeSecrets();
  const admin = await createAdminClientAsync();
  try {
    const result = await runFunnelEmails(admin,new Date(),300);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Funnel email run failed." },
      { status: 500 },
    );
  }
}
