import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { EnrollInviteClient } from "@/components/enrollment/enroll-invite-client";
import { PrivateEnrollClient } from "@/components/private-enroll-client";
import { isIpBlocked, isPrivateEnrollSecret, listPaidCourses, recentGrants, recordWrongSecret } from "@/lib/private-enroll";
import { createAdminClient } from "@/lib/supabase/admin";
import { hashEnrollmentLinkToken } from "@/lib/enrollment-links/token";

export const metadata: Metadata = { title: "Your invite", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function EnrollPage({ params }: { params: { token: string } }) {
  const token = decodeURIComponent(params.token ?? "").trim();
  const ip = headers().get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (isPrivateEnrollSecret(token) && !(await isIpBlocked(ip))) {
    const [courses, recent] = await Promise.all([listPaidCourses(), recentGrants()]);
    return <div className="min-h-screen bg-white"><PrivateEnrollClient token={token} courses={courses} recent={recent} /></div>;
  }
  // Existing enrollment invite links keep working; anything else is a normal 404.
  let inviteExists = false;
  try {
    const admin = createAdminClient() as any;
    const { data } = await admin.from("enrollment_links").select("id").eq("token_hash", hashEnrollmentLinkToken(token)).maybeSingle();
    inviteExists = Boolean(data);
  } catch { inviteExists = false; }
  if (!inviteExists) { await recordWrongSecret(ip); notFound(); }
  return (
    <div className="min-h-screen bg-gradient-to-b from-brand-50/80 to-white">
      <header className="border-b border-app/60 bg-white/70 px-4 py-4 backdrop-blur">
        <div className="mx-auto max-w-3xl font-display text-lg font-bold tracking-tight">DigitalSkillX</div>
      </header>
      <EnrollInviteClient token={token} />
    </div>
  );
}
