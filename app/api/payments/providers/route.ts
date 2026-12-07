import { NextResponse } from "next/server";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { paystackConfigured } from "@/lib/paystack";
import { bachsConfigured } from "@/lib/env-bachs";

export const dynamic = "force-dynamic";

/**
 * Which payment providers the checkout UI may offer. Bachs appears only
 * when BACHS_SECRET_KEY is configured; with it unset the response is
 * exactly ["paystack"] and the EnrollButton renders as before.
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
