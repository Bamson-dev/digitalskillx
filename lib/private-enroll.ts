import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { createStudentAccountAndEnroll } from "@/lib/admin-student-onboarding";
import { getPlatformSettingsAdmin } from "@/lib/platform-settings";
import { siteUrl } from "@/lib/org";
import { sendCourseEnrollmentEmail } from "@/lib/system-email-triggers";
import { sendEmail } from "@/lib/email";
import { esc } from "@/lib/email/format-letter";

export function isPrivateEnrollSecret(given: string): boolean {
  const secret = process.env.ADMIN_ENROLL_TOKEN ?? "";
  if (!secret || secret.length < 48 || !given) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

export async function recordWrongSecret(ip: string): Promise<boolean> {
  try {
    const admin = createAdminClient() as any;
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { data: blocked } = await admin.from("private_enroll_attempts").select("blocked_until").eq("ip", ip).gt("blocked_until", new Date().toISOString()).limit(1);
    if (blocked?.length) return true;
    await admin.from("private_enroll_attempts").insert({ ip });
    const { count } = await admin.from("private_enroll_attempts").select("id", { count: "exact", head: true }).eq("ip", ip).gte("created_at", since);
    if ((count ?? 0) > 20) {
      await admin.from("private_enroll_attempts").insert({ ip, blocked_until: new Date(Date.now() + 86400_000).toISOString(), alerted_at: new Date().toISOString() });
      await sendEmail({ to: "Bamzonline01@gmail.com", subject: "Private enrolment link: IP blocked after repeated wrong secrets", html: `<p style="font-family:Arial;font-size:17px">More than 20 wrong secrets in an hour from IP ${esc(ip)}. That IP is blocked for 24 hours. If this was not you, rotate the private link secret.</p>`, text: `More than 20 wrong secrets in an hour from IP ${ip}. Blocked for 24 hours.` }).catch(() => undefined);
      return true;
    }
  } catch { /* fail closed handled by caller 404 */ }
  return false;
}

export async function isIpBlocked(ip: string): Promise<boolean> {
  try {
    const admin = createAdminClient() as any;
    const { data } = await admin.from("private_enroll_attempts").select("id").eq("ip", ip).gt("blocked_until", new Date().toISOString()).limit(1);
    return Boolean(data?.length);
  } catch { return false; }
}

export async function listPaidCourses() {
  const admin = createAdminClient() as any;
  // Canonical published flag is visibility (admin/courses, payments, sitemap).
  // The legacy is_published column is not kept in sync for every course
  // (e.g. AI Ad Agency Program), so filtering on it hid published paid courses.
  // Draft paid courses are included so a hidden course can be granted through
  // this secret link before launch; draft stays hidden everywhere public.
  const { data, error } = await admin.from("courses").select("id,title,price_ngn,price_usd,visibility").in("visibility", ["published", "draft"]).order("title");
  if (error) throw new Error(error.message);
  return (data ?? []).filter((c: any) => Number(c.price_ngn) > 0 || Number(c.price_usd) > 0);
}

export async function recentGrants() {
  const admin = createAdminClient() as any;
  const { data } = await admin.from("private_enroll_log").select("*").eq("action", "grant").order("created_at", { ascending: false }).limit(20);
  return data ?? [];
}

export async function grantAccess(input: { email: string; name?: string; courseIds: string[]; ip: string; userAgent: string }) {
  const admin = createAdminClient() as any;
  const email = input.email.trim().toLowerCase();
  const fullName = (input.name ?? "").trim();
  if (!fullName) throw new Error("Student name is required.");
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await admin.from("private_enroll_log").select("id", { count: "exact", head: true }).eq("action", "grant").gte("created_at", hourAgo);
  if ((count ?? 0) >= 60) throw new Error("Rate limit reached: 60 grants an hour. Try again later.");
  // Live from the database on every grant: every published or draft paid course.
  const courses = await listPaidCourses();
  const chosen = courses.filter((c: any) => input.courseIds.includes(c.id));
  if (!chosen.length) throw new Error("Choose at least one course.");
  // Enrolments are recorded exactly as the admin backend records them,
  // under the admin account.
  const { data: adminProfile } = await admin.from("profiles").select("id").eq("role", "admin").order("created_at").limit(1).maybeSingle();
  if (!adminProfile?.id) throw new Error("Admin account not found.");
  const settings = await getPlatformSettingsAdmin();
  // Same function the admin backend add-student flow uses: identical
  // account, password assignment, welcome/credentials email, course access.
  const result = await createStudentAccountAndEnroll(admin, {
    fullName,
    email,
    courseIds: chosen.map((c: any) => c.id),
    enrolledBy: adminProfile.id,
    courseNames: chosen.map((c: any) => c.title),
    siteUrl: siteUrl(),
    brandColor: settings.primary_color,
  });
  if (!result.ok) throw new Error(result.error);
  // Recovery stop: close open recovery groups for this email.
  try { await admin.from("payment_recovery_groups").update({ is_open: false, recovery_status: "cancelled", next_message_at: null }).ilike("customer_email", email).eq("is_open", true); } catch { /* best effort */ }
  const titles = chosen.map((c: any) => c.title);
  const newlyTitles = chosen.filter((c: any) => result.newlyEnrolled.includes(c.id)).map((c: any) => c.title);
  const alreadyTitles = chosen.filter((c: any) => !result.newlyEnrolled.includes(c.id)).map((c: any) => c.title);
  // Repeat of courses they already have: no email, no duplicate Recent entry.
  if (!newlyTitles.length) {
    return { email, titles, newlyTitles, alreadyTitles, isNew: result.isNew, log: null, emailSent: false };
  }
  const emailSent = result.isNew ? Boolean(result.emailResult?.sent) : true;
  const { data: log } = await admin.from("private_enroll_log").insert({ action: "grant", email, student_id: result.canonicalStudentId, course_ids: chosen.map((c: any) => c.id), course_titles: titles, newly_enrolled: result.newlyEnrolled, already_enrolled: chosen.filter((c: any) => !result.newlyEnrolled.includes(c.id)).map((c: any) => c.id), is_new_account: result.isNew, ip: input.ip, user_agent: input.userAgent }).select("*").single();
  return { email, titles, newlyTitles, alreadyTitles, isNew: result.isNew, log, emailSent };
}

export async function undoGrant(logId: string, ip: string, userAgent: string) {
  const admin = createAdminClient() as any;
  const { data: log } = await admin.from("private_enroll_log").select("*").eq("id", logId).eq("action", "grant").maybeSingle();
  if (!log) throw new Error("Grant not found.");
  if (Date.now() - new Date(log.created_at).getTime() > 15 * 60_000) throw new Error("Undo is only available for 15 minutes.");
  const ids: string[] = log.newly_enrolled ?? [];
  if (ids.length && log.student_id) await admin.from("enrollments").delete().eq("student_id", log.student_id).in("course_id", ids);
  await admin.from("private_enroll_log").insert({ action: "undo", email: log.email, student_id: log.student_id, course_ids: ids, course_titles: log.course_titles, ip, user_agent: userAgent });
  return log;
}

export async function resendGrant(logId: string, ip: string, userAgent: string) {
  const admin = createAdminClient() as any;
  const { data: log } = await admin.from("private_enroll_log").select("*").eq("id", logId).eq("action", "grant").maybeSingle();
  if (!log) throw new Error("Grant not found.");
  const { data: profile } = await admin.from("profiles").select("full_name").eq("id", log.student_id).maybeSingle();
  for (const courseId of log.course_ids ?? []) {
    await sendCourseEnrollmentEmail({ studentId: log.student_id, courseId, fullName: profile?.full_name ?? "there", email: log.email });
  }
  await admin.from("private_enroll_log").insert({ action: "resend", email: log.email, student_id: log.student_id, course_ids: log.course_ids, course_titles: log.course_titles, ip, user_agent: userAgent });
  return log;
}
