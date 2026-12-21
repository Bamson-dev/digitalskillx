import { NextResponse, type NextRequest } from "next/server";
import { requireAdminApiAuth } from "@/lib/admin-api-auth";
import { enrollStudent } from "@/lib/enrollment-engine";
import { logImpersonation } from "@/lib/impersonation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const auth = await requireAdminApiAuth({ lite: true });
  if ("error" in auth) return auth.error;
  const { studentId, courseId } = (await request.json()) as { studentId: string; courseId: string };
  const { data: student } = await auth.admin.from("profiles").select("id,email,full_name").eq("id", studentId).maybeSingle();
  if (!student) return NextResponse.json({ error: "Student not found" }, { status: 404 });
  const result = await enrollStudent(auth.admin, {
    studentId: student.id,
    email: student.email,
    fullName: student.full_name ?? student.email,
    courseIds: [courseId],
    source: "admin",
    enrolledBy: auth.user.id,
    options: { emailMode: "none" },
  });
  await logImpersonation(auth.user.id, student.id, `grant_access:${courseId}`);
  return NextResponse.json({ ok: true, result });
}
