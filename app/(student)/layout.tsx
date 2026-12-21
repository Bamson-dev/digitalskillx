import { requireStudent } from "@/lib/auth";
import { StudentShell } from "@/components/student/student-shell";
import { AiAssistant } from "@/components/student/ai-assistant";
import { readImpersonation } from "@/lib/impersonation";
import { ImpersonationBar } from "@/components/student/impersonation-bar";

export default async function StudentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await requireStudent();
  const imp = await readImpersonation();

  return (
    <>
      {imp && imp.studentId === profile.id ? <ImpersonationBar name={imp.studentName} /> : null}
      <StudentShell name={profile.full_name ?? profile.email}>{children}</StudentShell>
      <AiAssistant />
    </>
  );
}
