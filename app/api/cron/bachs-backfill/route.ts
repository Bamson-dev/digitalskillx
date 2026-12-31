import { NextResponse, type NextRequest } from "next/server";
import { verifyCronSecret } from "@/lib/cron-auth";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { backfillBachsPayments } from "@/lib/payments/bachs-backfill";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;
/** Bachs safety net: scheduler calls window=48h every 5 min, 30d hourly + nightly 02:00 Lagos. */
export async function GET(request: NextRequest) {
  const auth = verifyCronSecret(request);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const raw = (request.nextUrl.searchParams.get("window") ?? "48h").toLowerCase();
  const m = /^(\d+)(h|d)$/.exec(raw);
  if (!m) return NextResponse.json({ ok: false, error: "Invalid window" }, { status: 400 });
  const ms = Number(m[1]) * (m[2] === "d" ? 86400000 : 3600000);
  if (ms < 3600000 || ms > 31 * 86400000) return NextResponse.json({ ok: false, error: "Invalid window" }, { status: 400 });
  await bootstrapRuntimeSecrets();
  const result = await backfillBachsPayments(new Date(Date.now() - ms));
  return NextResponse.json({ window: raw, ...result });
}
