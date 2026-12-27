import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { dismissWelcomeCard } from "@/lib/funnel/server";

export const dynamic = "force-dynamic";

/**
 * Welcome card "Not now": hide it for this student for 7 days,
 * server-side (funnel_welcome_dismissals), replacing localStorage so
 * the dismissal follows the student across devices.
 */
export async function POST(request: NextRequest) {
  const limited = await rateLimitedResponse(request, "funnel-welcome-dismiss", 60);
  if (limited) return limited;
  await bootstrapRuntimeSecrets();
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Log in first." }, { status: 401 });
  try {
    const admin = await createAdminClientAsync();
    const hideUntil = await dismissWelcomeCard(admin, user.id);
    return NextResponse.json({ ok: true, hideUntil });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not save dismissal." },
      { status: 500 },
    );
  }
}
