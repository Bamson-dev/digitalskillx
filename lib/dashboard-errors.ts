import "server-only";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email";

/** Record a student-page section error; alert owner at 3+ distinct students/hour. Never throws. */
export async function recordDashboardError(args: {
  studentId?: string | null;
  page: string;
  section: string;
  error: unknown;
}) {
  const message = args.error instanceof Error ? args.error.message : String(args.error);
  console.error(`[dashboard-error] ${args.page}/${args.section}`, args.error);
  try {
    const admin = await createAdminClientAsync();
    await admin.from("dashboard_page_errors").insert({
      student_id: args.studentId ?? null,
      page: args.page,
      section: args.section,
      message: message.slice(0, 1000),
    });
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { data } = await admin
      .from("dashboard_page_errors")
      .select("student_id,page,alerted_at")
      .gte("created_at", since);
    const rows = data ?? [];
    const distinct = new Set(rows.map((r) => r.student_id).filter(Boolean));
    const alreadyAlerted = rows.some((r) => r.alerted_at);
    if (distinct.size >= 3 && !alreadyAlerted) {
      const pages = [...new Set(rows.map((r) => r.page))].join(", ");
      await admin
        .from("dashboard_page_errors")
        .update({ alerted_at: new Date().toISOString() })
        .gte("created_at", since)
        .is("alerted_at", null);
      await sendEmail({
        to: "Bamzonline01@gmail.com",
        subject: "DigitalSkillX dashboard errors: 3+ students in 1 hour",
        text: `Dashboard/lesson errors hit ${distinct.size} different students in the last hour.\nPages: ${pages}\nLatest: ${args.page}/${args.section}: ${message}`,
        html: `<p>Dashboard/lesson errors hit ${distinct.size} different students in the last hour.</p><p>Pages: ${pages}</p><p>Latest: ${args.page}/${args.section}: ${message}</p>`,
        allowInternal: true,
      });
    }
  } catch (err) {
    console.error("[dashboard-error] record failed", err);
  }
}

/** Run a page section loader; on failure log, record, return fallback. Page never crashes. */
export async function safeSection<T>(
  page: string,
  section: string,
  studentId: string | null,
  fn: () => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    await recordDashboardError({ studentId, page, section, error });
    return fallback;
  }
}

/** 07:00 report line data: errors in last 24h by page. */
export async function getDashboardErrorSummary24h(): Promise<string> {
  try {
    const admin = await createAdminClientAsync();
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { data } = await admin
      .from("dashboard_page_errors")
      .select("page")
      .gte("created_at", since);
    const rows = data ?? [];
    if (!rows.length) return "Dashboard errors (24h): 0";
    const byPage = new Map<string, number>();
    for (const r of rows) byPage.set(r.page, (byPage.get(r.page) ?? 0) + 1);
    return `Dashboard errors (24h): ${rows.length} (${[...byPage].map(([p, n]) => `${p}: ${n}`).join(", ")})`;
  } catch {
    return "Dashboard errors (24h): unavailable";
  }
}
