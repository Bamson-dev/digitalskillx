import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { recordProductEvent } from "@/lib/record-product-event";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { TELEGRAM_CLICK_EVENT } from "@/lib/telegram-visibility";

const SURFACES = new Set([
  "dashboard",
  "course_page",
  "lesson_sidebar",
  "lesson_mobile",
  "first_lesson",
  "reminder",
  "course_community",
]);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Count a Telegram join-button tap. Fail-open, never blocks joining. */
export async function POST(request: NextRequest) {
  const limited = await rateLimitedResponse(request, "telegram-click", 60, 60 * 1000);
  if (limited) return limited;

  let body: { courseId?: unknown; surface?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const courseId =
    typeof body.courseId === "string" && UUID_RE.test(body.courseId)
      ? body.courseId
      : null;
  const surface =
    typeof body.surface === "string" && SURFACES.has(body.surface)
      ? body.surface
      : "unknown";

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { stored } = await recordProductEvent({
    event: TELEGRAM_CLICK_EVENT,
    courseId,
    studentId: user?.id ?? null,
    metadata: { surface },
  });
  return NextResponse.json({ ok: true, stored });
}
