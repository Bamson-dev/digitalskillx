import { NextResponse } from "next/server";
import { requireAdminApiAuth } from "@/lib/admin-api-auth";
import { resolveResendApiKey } from "@/lib/email/provider";
import { formatLetter } from "@/lib/email/format-letter";
import { AGENCY_EMAILS } from "@/lib/email/agency-emails-data";
import { isStagingServer } from "@/lib/staging-guard-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * One-time autopilot job (2026-12-21): reformat scheduled Agency
 * broadcasts 10-35 in Resend, copy unchanged, same schedule.
 * Email 9 was already done in the Resend UI.
 */
export async function POST() {
  // Broadcasts cannot be redirected to the staging inbox, so staging
  // must never touch them.
  if (isStagingServer()) {
    return NextResponse.json({ error: "Broadcasts are off on staging" }, { status: 503 });
  }
  const auth = await requireAdminApiAuth({ lite: true });
  if ("error" in auth) return auth.error;
  const apiKey = resolveResendApiKey();
  if (!apiKey) return NextResponse.json({ error: "Resend not configured" }, { status: 500 });
  const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };

  const listRes = await fetch("https://api.resend.com/broadcasts?limit=100", { headers });
  const list = (await listRes.json()) as { data?: Array<Record<string, unknown>> };
  const broadcasts = list.data ?? [];
  const results: Array<Record<string, unknown>> = [];

  for (const email of AGENCY_EMAILS) {
    if (email.n < 10) continue;
    const bc = broadcasts.find(
      (b) => String(b.name ?? "").includes(`Agency Email ${email.n}`) || b.subject === email.subject,
    );
    if (!bc) {
      results.push({ n: email.n, status: "not_found" });
      continue;
    }
    if (bc.status !== "scheduled" && bc.status !== "draft") {
      results.push({ n: email.n, status: `skipped_${String(bc.status)}` });
      continue;
    }
    const nn = String(email.n).padStart(2, "0");
    const link = `https://digitalskillx.com/agency/?a=AGENCY299&b=3d9f8a1c7e2b4f6a9c0d1e2f3a4b5c6d&utm_source=resend&utm_medium=email&utm_campaign=agency_launch_17dec&utm_content=e${nn}`;
    const { html, text } = formatLetter({
      subject: email.subject,
      preview: email.preview,
      greeting: email.greeting ?? undefined,
      paragraphs: [...email.paragraphs],
      signOff: "",
      paymentUrl: link,
      buttonLabel: "Join the AI Ad Agency Program",
      footerHtml:
        '<p style="margin:26px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.6;color:#666666"><a href="{{{RESEND_UNSUBSCRIBE_URL}}}" style="color:#666666">Unsubscribe</a></p>',
    });
    const id = String(bc.id);
    const scheduledAt = bc.scheduled_at ? String(bc.scheduled_at) : null;
    let patch = await fetch(`https://api.resend.com/broadcasts/${id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ html, text }),
    });
    let via = "patch";
    if (!patch.ok && scheduledAt) {
      // Scheduled broadcasts may be locked: cancel schedule, patch, re-schedule.
      await fetch(`https://api.resend.com/broadcasts/${id}/cancel`, { method: "POST", headers });
      patch = await fetch(`https://api.resend.com/broadcasts/${id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ html, text }),
      });
      via = "cancel+patch+reschedule";
      if (patch.ok) {
        const send = await fetch(`https://api.resend.com/broadcasts/${id}/send`, {
          method: "POST",
          headers,
          body: JSON.stringify({ scheduled_at: scheduledAt }),
        });
        if (!send.ok) {
          results.push({ n: email.n, status: "patched_reschedule_failed", code: send.status, scheduledAt });
          continue;
        }
      }
    }
    results.push({ n: email.n, status: patch.ok ? "updated" : "failed", code: patch.status, via, scheduledAt });
  }
  return NextResponse.json({ results, broadcasts: broadcasts.map(b=>({name:b.name,subject:b.subject,status:b.status})) });
}
