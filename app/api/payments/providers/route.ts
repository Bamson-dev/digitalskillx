import { NextResponse } from "next/server";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { paystackConfigured } from "@/lib/paystack";
import { bachsConfigured } from "@/lib/env-bachs";

export const dynamic = "force-dynamic";

/**
 * Which payment providers are configured. Gateways are bound to currency
 * (Paystack = NGN, Bachs = USD); the EnrollButton uses this only to know
 * whether the USD/Bachs checkout may be offered. Bachs appears only when
 * BACHS_SECRET_KEY is configured; with it unset the response contains no
 * "bachs" and USD mode shows its not-available state while NGN renders
 * exactly as before.
 */
export async function GET() {
  await bootstrapRuntimeSecrets();
  const providers: string[] = [];
  if (await paystackConfigured()) providers.push("paystack");
  if (await bachsConfigured()) providers.push("bachs");
  return NextResponse.json(
    { providers },
    { headers: { "Cache-Control": "private, max-age=60" } },
  );
}
