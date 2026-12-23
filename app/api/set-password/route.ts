import { NextResponse, type NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
export const dynamic = "force-dynamic"; export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  const { token, password } = await request.json();
  if (!token || !password || String(password).length < 8) return NextResponse.json({ error: "Choose a password of at least 8 characters." }, { status: 400 });
  const admin = createAdminClient() as any;
  const hash = createHash("sha256").update(String(token)).digest("hex");
  const { data: row } = await admin.from("private_enroll_password_tokens").select("*").eq("token_hash", hash).maybeSingle();
  if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) return NextResponse.json({ error: "This link has expired or was already used. Reply to your access email for help." }, { status: 400 });
  const { error } = await admin.auth.admin.updateUserById(row.student_id, { password: String(password), email_confirm: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  await admin.from("private_enroll_password_tokens").update({ used_at: new Date().toISOString() }).eq("id", row.id);
  return NextResponse.json({ ok: true });
}
