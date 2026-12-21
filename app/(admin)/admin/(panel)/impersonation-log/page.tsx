import { requireAdmin } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/admin-supabase";

export default async function ImpersonationLogPage() {
  await requireAdmin();
  const supabase = await getAdminSupabase();
  const { data } = await supabase
    .from("admin_impersonation_log")
    .select("admin_id, student_id, action, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Log in as student — log</h1>
      {(data ?? []).map((r, i) => (
        <p key={i} className="text-sm">{String(r.created_at)} — admin {r.admin_id} — student {r.student_id} — {r.action}</p>
      ))}
      {(data ?? []).length === 0 && <p className="text-sm">No sessions yet.</p>}
    </div>
  );
}
