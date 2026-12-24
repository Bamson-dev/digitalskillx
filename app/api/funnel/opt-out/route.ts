import { NextResponse, type NextRequest } from "next/server";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { findStudentByEmail } from "@/lib/funnel/server";

export const dynamic = "force-dynamic";

/**
 * Stop-sales: stops funnel promotions only. Course access, recovery and
 * agency email are untouched.
 */
export async function POST(request: NextRequest) {
  const limited = await rateLimitedResponse(request, "funnel-opt-out", 20);
  if (limited) return limited;
  await bootstrapRuntimeSecrets();
  const body = (await request.json().catch(() => ({}))) as { email?: string };
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!email || !email.includes("@")) {
    return NextResponse.json({ error: "Enter your email address." }, { status: 400 });
  }
  const admin = await createAdminClientAsync();
  const student = await findStudentByEmail(admin, email);
  const { error } = await admin.from("funnel_email_optouts").upsert(
    { email, student_id: student?.id ?? null },
    { onConflict: "email" },
  );
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
