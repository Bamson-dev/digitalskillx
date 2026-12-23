import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { enrollStudent } from "@/lib/enrollment-engine";
import { findProfileByEmail, generateStrongPassword } from "@/lib/admin-student-onboarding";
import { sendEmail } from "@/lib/email";
import { esc } from "@/lib/email/format-letter";
import { normalizePublicOrigin } from "@/lib/public-site-origin";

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
  const { data, error } = await admin.from("courses").select("id,title,price_ngn,price_usd,visibility").eq("visibility", "published").order("title");
  if (error) throw new Error(error.message);
  return (data ?? []).filter((c: any) => Number(c.price_ngn) > 0 || Number(c.price_usd) > 0);
}

export async function recentGrants() {
  const admin = createAdminClient() as any;
  const { data } = await admin.from("private_enroll_log").select("*").eq("action", "grant").order("created_at", { ascending: false }).limit(20);
  return data ?? [];
}

function firstName(name?: string | null) { return name?.trim().split(/\s+/)[0] || "there"; }

export function buildAccessEmail(opts: { name?: string | null; email: string; titles: string[]; isNew: boolean; actionUrl: string }) {
  const subject = `Your access to ${opts.titles.join(", ")} is ready`;
  const preview = "Everything is set. Here's how to start.";
  const listText = opts.titles.join("\n");
  const paras = opts.isNew
    ? [`Hi ${firstName(opts.name)},`, "Your access is ready. You can now start:", listText, "First, set your password so you can sign in. Tap the button below. The link works for 7 days.", "[button]", `After that, sign in any time at digitalskillx.com with this email address: ${opts.email}`, "If anything doesn't open, reply to this email and I'll help you.", "Bamidele"]
    : [`Hi ${firstName(opts.name)},`, "Your access is ready. You can now start:", listText, `Sign in with this email address: ${opts.email}`, "[button]", 'Forgot your password? Tap "Forgot password" on the sign-in page.', "If anything doesn't open, reply to this email and I'll help you.", "Bamidele"];
  const label = opts.isNew ? "SET MY PASSWORD AND START" : "GO TO MY COURSES";
  const RED = "#C00000";
  const btn = `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 16px"><tr><td bgcolor="${RED}" style="background-color:${RED};background-image:linear-gradient(${RED},${RED});border-radius:6px"><a href="${esc(opts.actionUrl)}" style="display:inline-block;padding:14px 26px;font-family:Arial,Helvetica,sans-serif;font-size:17px;font-weight:bold;color:#ffffff;text-decoration:none"><span style="color:#ffffff">${label}</span></a></td></tr></table>`;
  const P = 'style="margin:0 0 16px;font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:1.6;color:#1A1A1A"';
  const blocks = paras.map((p) => {
    if (p === "[button]") return btn;
    if (p === listText) return opts.titles.map((t) => `<p ${P}><strong>${esc(t)}</strong></p>`).join("");
    return `<p ${P}>${esc(p)}</p>`;
  }).join("\n");
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>${esc(subject)}</title></head><body style="margin:0;background:#ffffff"><div style="display:none;max-height:0;overflow:hidden">${esc(preview)}</div><div style="max-width:600px;margin:0 auto;padding:28px 18px;background:#ffffff">${blocks}</div></body></html>`;
  const text = paras.map((p) => (p === "[button]" ? opts.actionUrl : p)).join("\n\n");
  return { subject, html, text };
}

async function sendAccessEmail(admin: any, opts: { studentId: string; name?: string | null; email: string; titles: string[]; isNew: boolean }) {
  const origin = normalizePublicOrigin(process.env.NEXT_PUBLIC_SITE_URL) || "https://digitalskillx.com";
  let actionUrl = `${origin}/dashboard`;
  if (opts.isNew) {
    const token = randomBytes(32).toString("hex");
    const hash = createHash("sha256").update(token).digest("hex");
    await admin.from("private_enroll_password_tokens").insert({ token_hash: hash, student_id: opts.studentId, email: opts.email, expires_at: new Date(Date.now() + 7 * 86400_000).toISOString() });
    actionUrl = `${origin}/set-password/${token}`;
  }
  const tpl = buildAccessEmail({ ...opts, actionUrl });
  const result: any = await sendEmail({ to: opts.email, subject: tpl.subject, html: tpl.html, text: tpl.text, from: "Bamidele Oyelami <courses@digitalskillx.com>", replyTo: "Bamzonline01@gmail.com" });
  if (result?.skipped || result?.error) throw new Error("Access email could not be sent.");
  return result;
}

export async function grantAccess(input: { email: string; name?: string; courseIds: string[]; ip: string; userAgent: string }) {
  const admin = createAdminClient() as any;
  const email = input.email.trim().toLowerCase();
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await admin.from("private_enroll_log").select("id", { count: "exact", head: true }).eq("action", "grant").gte("created_at", hourAgo);
  if ((count ?? 0) >= 60) throw new Error("Rate limit reached: 60 grants an hour. Try again later.");
  const courses = await listPaidCourses();
  const chosen = courses.filter((c: any) => input.courseIds.includes(c.id));
  if (!chosen.length) throw new Error("Choose at least one course.");
  let profile = await findProfileByEmail(admin, email);
  const isNew = !profile;
  let studentId = profile?.id as string | undefined;
  if (!studentId) {
    const created = await admin.auth.admin.createUser({ email, password: generateStrongPassword(), email_confirm: true, user_metadata: { full_name: input.name || email.split("@")[0] } });
    if (created.error || !created.data?.user) throw new Error(created.error?.message ?? "Could not create account.");
    studentId = created.data.user.id;
    await admin.from("profiles").upsert({ id: studentId, email, full_name: input.name || email.split("@")[0], role: "student", is_suspended: false }, { onConflict: "id" });
  }
  const result = await enrollStudent(admin, { studentId: studentId!, email, fullName: profile?.full_name || input.name || email, courseIds: chosen.map((c: any) => c.id), source: "Manual: private link" as any, options: { emailMode: "none" } });
  // Recovery stop: close open recovery groups for this email.
  try { await admin.from("payment_recovery_groups").update({ is_open: false, recovery_status: "cancelled", next_message_at: null }).ilike("customer_email", email).eq("is_open", true); } catch { /* best effort */ }
  const titles = chosen.map((c: any) => c.title);
  const newlyTitles = chosen.filter((c: any) => result.newlyEnrolled.includes(c.id)).map((c: any) => c.title);
  const alreadyTitles = chosen.filter((c: any) => result.alreadyEnrolled.includes(c.id)).map((c: any) => c.title);
  // Repeat of courses they already have: no access email, no duplicate
  // Recent grant entry — just report "Already had access".
  if (!newlyTitles.length) {
    return { email, titles, newlyTitles, alreadyTitles, isNew, log: null, emailSent: false };
  }
  await sendAccessEmail(admin, { studentId: result.studentId, name: profile?.full_name || input.name, email, titles, isNew });
  const { data: log } = await admin.from("private_enroll_log").insert({ action: "grant", email, student_id: result.studentId, course_ids: chosen.map((c: any) => c.id), course_titles: titles, newly_enrolled: result.newlyEnrolled, already_enrolled: result.alreadyEnrolled, is_new_account: isNew, ip: input.ip, user_agent: input.userAgent }).select("*").single();
  return { email, titles, newlyTitles, alreadyTitles, isNew, log, emailSent: true };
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
  await sendAccessEmail(admin, { studentId: log.student_id, name: profile?.full_name, email: log.email, titles: log.course_titles ?? [], isNew: Boolean(log.is_new_account) });
  await admin.from("private_enroll_log").insert({ action: "resend", email: log.email, student_id: log.student_id, course_ids: log.course_ids, course_titles: log.course_titles, ip, user_agent: userAgent });
  return log;
}
