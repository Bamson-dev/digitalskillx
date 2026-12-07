import { NextResponse, type NextRequest } from "next/server";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { siteUrl } from "@/lib/org";
import { secureLog } from "@/lib/secure-log";
import { computePurchaseStatus, isValidPurchaseReference } from "@/lib/purchase-status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

/**
 * GET /api/purchase-status?reference=<paystack reference>
 *
 * Read-only. Used by the post-payment page to show real fulfilment state.
 * Reports "paid" only for a transaction the server already verified and
 * enrolled. Never trusts the browser. Returns no raw personal data; a
 * verified paid Masterclass purchase also carries SHA-256 hashed buyer
 * identifiers (userData) for Meta Pixel Advanced Matching.
 */
export async function GET(request: NextRequest) {
  const reference = request.nextUrl.searchParams.get("reference")?.trim() ?? "";
  if (!isValidPurchaseReference(reference)) {
    return NextResponse.json({ error: "Invalid reference" }, { status: 400, headers: NO_STORE });
  }

  try {
    const admin = await createAdminClientAsync();
    const { data: transaction } = await admin
      .from("transactions")
      .select("status, student_id, course_id, amount, currency, paystack_data")
      .eq("reference", reference)
      .maybeSingle();

    let enrolled = false;
    let profile: { email: string | null; full_name: string | null } | null = null;
    if (transaction?.student_id && transaction.course_id) {
      const { data: enrollment } = await admin
        .from("enrollments")
        .select("id")
        .eq("student_id", transaction.student_id)
        .eq("course_id", transaction.course_id)
        .maybeSingle();
      enrolled = Boolean(enrollment);
    }
    if (transaction?.student_id) {
      // Buyer account fields feed only the Advanced Matching hashes; the raw
      // values never leave this handler (computePurchaseStatus hashes them).
      const { data: profileRow } = await admin
        .from("profiles")
        .select("email, full_name")
        .eq("id", transaction.student_id)
        .maybeSingle();
      profile = profileRow ?? null;
    }

    const result = computePurchaseStatus({
      transaction: transaction
        ? {
            status: transaction.status,
            course_id: transaction.course_id,
            amount: transaction.amount,
            currency: transaction.currency,
            paystack_data: transaction.paystack_data,
          }
        : null,
      enrolled,
      siteBaseUrl: siteUrl(),
      profile,
    });

    return NextResponse.json(result, { status: 200, headers: NO_STORE });
  } catch (err) {
    secureLog("error", "purchase-status", "lookup_failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    // The caller treats this as "still confirming". It never reads as success.
    return NextResponse.json({ error: "Status unavailable" }, { status: 503, headers: NO_STORE });
  }
}
