import { NextResponse, type NextRequest } from "next/server";
import { requireAdminApiAuth } from "@/lib/admin-api-auth";
import {
  IMPERSONATE_COOKIE,
  IMPERSONATE_MAX_AGE,
  closestEmails,
  createImpersonationToken,
  logImpersonation,
  readImpersonation,
} from "@/lib/impersonation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Start Log in as student. Admin only, checked server-side. */
export async function POST(request: NextRequest) {
  const auth = await requireAdminApiAuth({ lite: true });
  if ("error" in auth) return auth.error;
  const body = (await request.json().catch(() => ({}))) as { email?: string; studentId?: string };
  const admin = auth.admin;

  let student: { id: string; email: string; full_name: string | null } | null = null;
  if (body.studentId) {
    const { data } = await admin.from("profiles").select("id,email,full_name").eq("id", body.studentId).maybeSingle();
    student = data;
  } else if (body.email) {
    const email = body.email.trim().toLowerCase();
    const { data } = await admin.from("profiles").select("id,email,full_name").ilike("email", email).maybeSingle();
    student = data;
    if (!student) {
      const { data: all } = await admin.from("profiles").select("email").limit(5000);
      const suggestions = closestEmails(email, (all ?? []).map((r) => r.email).filter(Boolean));
      return NextResponse.json({ ok: false, suggestions }, { status: 404 });
    }
  }
  if (!student) return NextResponse.json({ ok: false, suggestions: [] }, { status: 404 });

  const token = await createImpersonationToken(auth.user.id, student.id, student.full_name ?? student.email);
  await logImpersonation(auth.user.id, student.id, "session_start");
  const res = NextResponse.json({ ok: true, redirect: "/dashboard" });
  res.cookies.set(IMPERSONATE_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: IMPERSONATE_MAX_AGE,
  });
  return res;
}

/** Exit impersonation, return to admin. */
export async function DELETE() {
  const imp = await readImpersonation();
  if (imp) await logImpersonation(imp.adminId, imp.studentId, "session_exit");
  const res = NextResponse.json({ ok: true, redirect: "/admin/dashboard" });
  res.cookies.set(IMPERSONATE_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return res;
}
