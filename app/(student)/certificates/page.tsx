import type { Metadata } from "next";
import { safeSection } from "@/lib/dashboard-errors";
import Link from "next/link";
import { Award, Clock, Download } from "lucide-react";
import { requireStudent } from "@/lib/auth";
import { getStudentCertificates, getStudentPendingCertificates } from "@/lib/student-certificates";
import { Card } from "@/components/ui/card";
import { formatDate } from "@/lib/utils";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { fetchPublishedCourses, type CatalogCourse } from "@/lib/published-courses";
import { getCourseRecommendationsForDisplay } from "@/lib/course-recommendations";

export const metadata: Metadata = { title: "Certificates" };

export default async function CertificatesPage() {
  const profile = await requireStudent();
  const certificates = await safeSection("certificates", "certificates", profile.id, () => getStudentCertificates(profile.id), []);
  const pending = await getStudentPendingCertificates(profile.id).catch(() => []);

  let nextStepHref: string | null = null;
  let nextStepTitle: string | null = null;

  if (certificates.length > 0) {
    try {
      await bootstrapRuntimeSecrets();
      const supabase = createClient();
      const admin = await createAdminClientAsync(supabase);
      const seedCourseId = certificates[0]?.courseId;
      if (seedCourseId) {
        const catalog = await fetchPublishedCourses<CatalogCourse>(
          "id, title, description, short_description, thumbnail_url, price_ngn, price_usd, instructor_name, created_at, is_coming_soon, category:course_categories(name)",
        );
        const recommendable = catalog.map((c) => ({
          ...c,
          category_name: c.category?.name ?? null,
        }));
        const { data: ownedRows } = await admin
          .from("enrollments")
          .select("course_id")
          .eq("student_id", profile.id);
        const ownedIds = new Set<any>((ownedRows ?? []).map((r) => r.course_id));
        const recs = await getCourseRecommendationsForDisplay(admin, {
          courseId: seedCourseId,
          catalog: recommendable,
          ownedIds,
          kind: ["next_step", "upsell", "cross_sell", "related"],
          limit: 1,
        });
        const first = recs[0];
        if (first?.course?.id) {
          nextStepHref = `/course/${first.course.id}`;
          nextStepTitle = first.course.title;
        }
      }
    } catch (err) {
      console.error("[CertificatesPage] next-step recommendation failed", err);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Certificates</h1>
        <p className="mt-1 text-sm text-muted">
          Certificates you&apos;ve earned by completing courses.
        </p>
      </div>

      {pending.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {pending.map((p) => (
            <Card key={p.courseId} className="flex items-center gap-4">
              <div className="rounded-lg bg-amber-50 p-3 text-amber-600">
                <Clock className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate font-semibold">{p.courseTitle}</h3>
                <p className="text-sm text-neutral-700">Certificate pending</p>
                <p className="text-xs text-muted">
                  You completed this course on {formatDate(p.completedAt)}. Your certificate is
                  being prepared and will appear here.
                </p>
              </div>
            </Card>
          ))}
        </div>
      ) : null}

      {certificates.length === 0 ? (
        pending.length === 0 ? (
          <Card className="space-y-3 p-6 text-center text-sm text-muted">
            <p>No certificates yet. Complete a course to earn one.</p>
            <Link href="/courses" className="inline-flex font-semibold text-brand hover:underline">
              Go to my courses
            </Link>
          </Card>
        ) : null
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {certificates.map((c) => (
              <Card key={c.id} className="flex items-center gap-4 transition-shadow hover:shadow-md">
                <div className="rounded-lg bg-brand-50 p-3 text-brand">
                  <Award className="h-6 w-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="truncate font-semibold">{c.courseTitle ?? "Course"}</h3>
                  <p className="truncate text-sm text-neutral-700">{c.recipientName}</p>
                  <p className="text-xs text-muted">
                    #{c.certificateNumber} · Issued {formatDate(c.issuedAt)} ·{" "}
                    {c.isValid ? "Valid" : "Revoked"}
                  </p>
                  <p className="mt-2 flex flex-wrap gap-3 text-sm font-semibold">
                    <Link href={`/certificates/${c.id}`} className="text-brand hover:underline">
                      View certificate
                    </Link>
                    {c.isValid ? (
                      <a
                        href={`/api/certificates/${c.id}/pdf`}
                        className="inline-flex items-center gap-1 text-brand hover:underline"
                      >
                        <Download className="h-3.5 w-3.5" /> Download PDF
                      </a>
                    ) : null}
                  </p>
                </div>
              </Card>
            ))}
          </div>
          {nextStepHref ? (
            <p className="text-sm text-neutral-600">
              <Link href={nextStepHref} className="font-medium text-brand hover:underline">
                Recommended next step
              </Link>
              {nextStepTitle ? <span className="text-muted"> — {nextStepTitle}</span> : null}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
