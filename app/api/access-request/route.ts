import { NextResponse, type NextRequest } from "next/server";
import { createAccessRequest } from "@/lib/access-requests";
import { parseAccessRequest } from "@/lib/access-requests-shared";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { clientIp } from "@/lib/rate-limit";
import { secureLog } from "@/lib/secure-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Public: a buyer asks for access. Gives nothing by itself; the owner decides. */
export async function POST(request: NextRequest) {
  const limited = await rateLimitedResponse(request, "access-request", 10, 60 * 60_000);
  if (limited) return limited;
  const body = await request.json().catch(() => null);
  // Hidden field only bots fill. Answer as normal and save nothing.
  if (body?.website) return NextResponse.json({ ok: true });
  const parsed = parseAccessRequest(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    await createAccessRequest(parsed.value, clientIp(request));
    return NextResponse.json({ ok: true });
  } catch (e) {
    secureLog("error", "access-request", "save_failed", { error: e instanceof Error ? e.message : "unknown" });
    return NextResponse.json({ error: "We could not save your request. Please try again." }, { status: 500 });
  }
}
