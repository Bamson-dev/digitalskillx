import { NextResponse, type NextRequest } from "next/server";
import { grantAccess, isIpBlocked, isPrivateEnrollSecret, recordWrongSecret, resendGrant, undoGrant } from "@/lib/private-enroll";
export const dynamic = "force-dynamic"; export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const token = request.headers.get("x-private-enroll-token") ?? "";
  if (await isIpBlocked(ip) || !isPrivateEnrollSecret(token)) { await recordWrongSecret(ip); return new NextResponse("Not Found", { status: 404 }); }
  try {
    const body = await request.json(); const ua = request.headers.get("user-agent") ?? "";
    if (body.action === "grant") {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email ?? "").trim())) return NextResponse.json({ error: "Enter a valid student email." }, { status: 400 });
      return NextResponse.json(await grantAccess({ email: body.email, name: body.name, courseIds: body.courseIds ?? [], ip, userAgent: ua }));
    }
    if (body.action === "undo") { await undoGrant(body.logId, ip, ua); return NextResponse.json({ ok: true }); }
    if (body.action === "resend") { await resendGrant(body.logId, ip, ua); return NextResponse.json({ ok: true }); }
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (e: any) { return NextResponse.json({ error: e?.message ?? "Something went wrong." }, { status: 400 }); }
}
