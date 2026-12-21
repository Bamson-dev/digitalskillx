import { getAdminSupabase } from "@/lib/admin-supabase";
import { closestEmails } from "@/lib/impersonation";
import { GrantAccessButton } from "@/components/admin/grant-access-button";

/** Access check panel: courses held + successful payments incl. similar emails. */
export async function AccessCheckPanel({ studentId, email }: { studentId: string; email: string }) {
  const supabase = await getAdminSupabase();
  const [{ data: enrollments }, { data: payments }, { data: allPayments }] = await Promise.all([
    supabase.from("enrollments").select("enrolled_at, course_id, course:courses(title)").eq("student_id", studentId),
    supabase.from("transactions").select("reference, amount, created_at, course_id, course:courses(title)")
      .eq("student_id", studentId).eq("status", "success").order("created_at", { ascending: false }).limit(50),
    supabase.from("transactions").select("reference, amount, created_at, course_id, student_id, course:courses(title), student:profiles(email)")
      .eq("status", "success").order("created_at", { ascending: false }).limit(1000),
  ]);
  const enrolledIds = new Set((enrollments ?? []).map((e) => e.course_id));
  const similar = (allPayments ?? []).filter((p) => {
    const em = Array.isArray(p.student) ? p.student[0]?.email : (p.student as { email?: string } | null)?.email;
    return em && em.toLowerCase() !== email.toLowerCase() && closestEmails(email, [em]).length > 0;
  });
  const paidNotHeld = [...(payments ?? []), ...similar].filter((p) => p.course_id && !enrolledIds.has(p.course_id));

  return (
    <div className="rounded-lg border p-4 space-y-4">
      <h2 className="font-bold">Access check</h2>
      <div>
        <h3 className="text-sm font-semibold">Courses they have</h3>
        {(enrollments ?? []).length === 0 && <p className="text-sm">None yet.</p>}
        {(enrollments ?? []).map((e, i) => {
          const c = Array.isArray(e.course) ? e.course[0] : e.course;
          return <p key={i} className="text-sm">{c?.title ?? e.course_id} — since {String(e.enrolled_at).slice(0, 10)}</p>;
        })}
      </div>
      <div>
        <h3 className="text-sm font-semibold">Successful payments</h3>
        {(payments ?? []).map((p, i) => {
          const c = Array.isArray(p.course) ? p.course[0] : p.course;
          return <p key={i} className="text-sm">{c?.title ?? "Product"} — Paystack {p.reference} — {String(p.created_at).slice(0, 10)}</p>;
        })}
        {similar.map((p, i) => {
          const c = Array.isArray(p.course) ? p.course[0] : p.course;
          const em = Array.isArray(p.student) ? p.student[0]?.email : (p.student as { email?: string } | null)?.email;
          return <p key={`s${i}`} className="text-sm text-red-700">Possible second account: {em} — {c?.title ?? "Product"} — Paystack {p.reference}</p>;
        })}
      </div>
      {paidNotHeld.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">Paid but not granted</h3>
          {paidNotHeld.map((p, i) => {
            const c = Array.isArray(p.course) ? p.course[0] : p.course;
            return (
              <p key={i} className="text-sm">{c?.title ?? p.course_id}{" "}
                <GrantAccessButton studentId={studentId} courseId={String(p.course_id)} /></p>
            );
          })}
        </div>
      )}
    </div>
  );
}
