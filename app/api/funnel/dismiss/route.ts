import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { recordFunnelEvent } from "@/lib/funnel/server";

export const dynamic = "force-dynamic";

/** Close a lesson offer. It stays closed for that student and product. */
export async function POST(request: NextRequest) {
  const limited = await rateLimitedResponse(request, "funnel-dismiss", 60);
  if (limited) return limited;
  await bootstrapRuntimeSecrets();
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Log in first." }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as {
    targetType?: string;
    targetId?: string;
    sourceType?: string;
    sourceId?: string;
  };
  if (
    (body.targetType !== "course" && body.targetType !== "digital_product") ||
    !body.targetId
  ) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const admin = await createAdminClientAsync();
  await admin.from("funnel_lesson_dismissals").upsert(
    { student_id: user.id, target_type: body.targetType, target_id: body.targetId },
    { onConflict: "student_id,target_type,target_id" },
  );
  await recordFunnelEvent(admin, {
    studentId: user.id,
    eventType: "dismissed",
    surface: "lesson",
    source:
      body.sourceType && body.sourceId
        ? { type: body.sourceType as "course" | "digital_product", id: body.sourceId }
        : null,
    target: { type: body.targetType, id: body.targetId },
  });
  return NextResponse.json({ ok: true });
}
