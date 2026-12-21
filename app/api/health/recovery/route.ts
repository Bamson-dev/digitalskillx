import { NextResponse } from "next/server";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { loadRecoveryHealth } from "@/lib/payment-recovery/health";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Public recovery health for UptimeRobot: 200 while the 5-minute cycle
 * heartbeat is fresh (<1h) and no API error has persisted 30+ minutes;
 * 503 otherwise, so UptimeRobot alerts the owner if recovery stops.
 */
export async function GET() {
  try {
    const admin = await createAdminClientAsync();
    const health = await loadRecoveryHealth(admin as never);
    const now = Date.now();
    const lastChecked = health?.last_checked_at ? Date.parse(health.last_checked_at) : 0;
    const errorSince = health?.error_since ? Date.parse(health.error_since) : 0;
    const stale = !lastChecked || now - lastChecked > 3_600_000;
    const erroring = errorSince > 0 && now - errorSince > 30 * 60_000;
    const ok = !stale && !erroring;
    return NextResponse.json(
      {
        ok,
        last_checked_at: health?.last_checked_at ?? null,
        last_sent_at: health?.last_sent_at ?? null,
        last_error: health?.last_error ?? null,
        error_since: health?.error_since ?? null,
      },
      { status: ok ? 200 : 503 },
    );
  } catch {
    return NextResponse.json({ ok: false, error: "health_unavailable" }, { status: 503 });
  }
}
