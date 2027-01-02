import "server-only";
import { answerTap, editOwnerMessage, readBotConfig, sendToOwner } from "@/lib/access-bot";
import {
  PROCESSING_STALE_MINUTES,
  courseIdsForProducts,
  decidedKeyboard,
  decidedMessage,
  parseCallbackData,
  pendingKeyboard,
  productLines,
  productsKey,
  reminderDue,
  requestMessage,
  waitedText,
  type AccessRequestInput,
  type AccessRequestRow,
} from "@/lib/access-requests-shared";
import { sendEmail } from "@/lib/email";
import { esc } from "@/lib/email/format-letter";
import { siteUrl } from "@/lib/org";
import { getEmailSenderConfig } from "@/lib/platform-settings";
import { grantAccess, listPaidCourses } from "@/lib/private-enroll";
import { secureLog } from "@/lib/secure-log";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendCourseEnrollmentEmail } from "@/lib/system-email-triggers";

const db = () => createAdminClient() as any;

/** The reply-to address from Admin settings; also where owner alerts go. */
export async function supportEmail(): Promise<string> {
  const sender = await getEmailSenderConfig();
  return sender.replyTo ?? sender.fromAddress;
}

async function patch(id: string, fields: Record<string, unknown>) {
  const { error } = await db().from("access_requests").update(fields).eq("id", id);
  if (error) throw new Error(error.message);
}

async function byId(id: string): Promise<AccessRequestRow | null> {
  const { data, error } = await db().from("access_requests").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data ?? null;
}

/** Save a request and tell the owner. Repeats of an open request change nothing. */
export async function createAccessRequest(input: AccessRequestInput, ip: string): Promise<void> {
  const { data, error } = await db()
    .from("access_requests")
    .insert({
      full_name: input.fullName,
      email: input.email,
      product_keys: input.productKeys,
      products_key: productsKey(input.productKeys),
      ip,
    })
    .select("*")
    .single();
  if (error) {
    if (error.code === "23505") return;
    throw new Error(error.message);
  }
  // The request is saved. A Telegram or email problem must never fail the buyer;
  // the five-minute job sends anything that did not go out.
  await notifyOwner(data as AccessRequestRow).catch((e) =>
    secureLog("error", "access-requests", "notify_failed", { error: e instanceof Error ? e.message : "unknown" }),
  );
}

async function notifyOwner(row: AccessRequestRow): Promise<void> {
  const { count } = await db()
    .from("access_requests")
    .select("id", { count: "exact", head: true })
    .eq("email", row.email)
    .neq("id", row.id);
  const messageId = await sendToOwner(requestMessage(row, { earlier: count ?? 0 }), pendingKeyboard(row.id));
  if (messageId) {
    await patch(row.id, {
      notified_at: new Date().toISOString(),
      telegram_messages: [...(row.telegram_messages ?? []), messageId],
    });
    return;
  }
  const config = await readBotConfig();
  if (config?.bot_token && config.owner_chat_id) return; // Telegram hiccup: the job retries.
  // No bot connected yet: email the owner instead.
  const link = `${siteUrl()}/admin/access-requests`;
  const bought = productLines(row.product_keys).join(", ");
  const sent = await sendEmail({
    to: await supportEmail(),
    subject: `Access request: ${row.full_name}`,
    html: `<p style="font-family:Arial;font-size:17px">Name: ${esc(row.full_name)}<br>Paid with: ${esc(row.email)}<br>Bought: ${esc(bought)}</p><p style="font-family:Arial;font-size:17px"><a href="${link}">Open access requests</a></p>`,
    text: `Name: ${row.full_name}\nPaid with: ${row.email}\nBought: ${bought}\n\n${link}`,
  });
  if ("messageId" in sent) await patch(row.id, { notified_at: new Date().toISOString() });
}

export type DecisionResult = { ok: boolean; message: string };

async function refreshMessages(id: string, extraMessageId?: number) {
  const row = await byId(id);
  if (!row) return;
  const ids = [...new Set([...(row.telegram_messages ?? []), ...(extraMessageId ? [extraMessageId] : [])])];
  const open = row.status === "pending" || row.status === "processing";
  const text = open ? requestMessage(row) : decidedMessage(row);
  const keyboard = open ? pendingKeyboard(row.id) : decidedKeyboard(row);
  for (const messageId of ids) await editOwnerMessage(messageId, text, keyboard);
}

/** Runs the same grant path as the private enrolment link. */
async function giveAccess(row: AccessRequestRow): Promise<string> {
  const courseIds = courseIdsForProducts(row.product_keys);
  const available = new Set((await listPaidCourses()).map((c: any) => c.id));
  if (!courseIds.length || courseIds.some((id) => !available.has(id))) {
    throw new Error("A course in this purchase is missing on DigitalSkillX.");
  }
  const result = await grantAccess({
    email: row.email,
    name: row.full_name,
    courseIds,
    ip: "access-request",
    userAgent: `access-request:${row.id}`,
  });
  if (result.newlyTitles.length) {
    return result.emailSent
      ? `Access given to: ${result.newlyTitles.join(", ")}. Email sent.`
      : `Access given to: ${result.newlyTitles.join(", ")}. The email did NOT send. Ask the buyer to use Forgot password on the login page.`;
  }
  // They already have everything, so they most likely lost the email.
  const { data: profile } = await db().from("profiles").select("id, full_name").ilike("email", row.email.replace(/[\\%_]/g, "\\$&")).maybeSingle();
  if (profile) {
    for (const courseId of courseIds) {
      await sendCourseEnrollmentEmail({
        studentId: profile.id,
        courseId,
        fullName: profile.full_name ?? row.full_name,
        email: row.email,
      });
    }
  }
  return "This buyer already had access. The access email went out again.";
}

export async function approveRequest(id: string, via: "telegram" | "admin", messageId?: number): Promise<DecisionResult> {
  // Claim first: two taps, or a Telegram retry, can never run the grant twice.
  const { data: claimed, error } = await db()
    .from("access_requests")
    .update({ status: "processing", processing_at: new Date().toISOString() })
    .eq("id", id)
    .in("status", ["pending", "rejected"])
    .select("*")
    .maybeSingle();
  if (error) {
    return error.code === "23505"
      ? { ok: false, message: "A newer request from this buyer is open. Use that one." }
      : { ok: false, message: "Could not save. Try again." };
  }
  if (!claimed) {
    const row = await byId(id);
    if (row?.status === "approved") await refreshMessages(id, messageId);
    return { ok: false, message: row ? `Already ${row.status}.` : "Request not found." };
  }
  try {
    const note = await giveAccess(claimed as AccessRequestRow);
    await patch(id, {
      status: "approved",
      decided_via: via,
      decided_at: new Date().toISOString(),
      result_note: note,
      last_error: null,
    });
    await refreshMessages(id, messageId);
    return { ok: true, message: note };
  } catch (e) {
    const message = e instanceof Error ? e.message : "Something went wrong.";
    secureLog("error", "access-requests", "approve_failed", { id, error: message });
    await patch(id, { status: "pending", last_error: message });
    await refreshMessages(id, messageId);
    return { ok: false, message: `Not done: ${message}` };
  }
}

export async function rejectRequest(id: string, via: "telegram" | "admin", messageId?: number): Promise<DecisionResult> {
  const { data, error } = await db()
    .from("access_requests")
    .update({ status: "rejected", decided_via: via, decided_at: new Date().toISOString(), result_note: null, last_error: null })
    .eq("id", id)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, message: "Could not save. Try again." };
  if (!data) {
    const row = await byId(id);
    return { ok: false, message: row ? `Already ${row.status}.` : "Request not found." };
  }
  await refreshMessages(id, messageId);
  return { ok: true, message: "Rejected." };
}

export async function handleTap(callback: { id: string; data?: string; messageId?: number }): Promise<void> {
  const parsed = parseCallbackData(callback.data);
  if (!parsed) return answerTap(callback.id, "Unknown button.");
  if (parsed.action === "reject") {
    const result = await rejectRequest(parsed.id, "telegram", callback.messageId);
    return answerTap(callback.id, result.message.slice(0, 190));
  }
  // Answer at once: creating an account and sending email takes some seconds.
  await answerTap(callback.id, "Giving access now.");
  const result = await approveRequest(parsed.id, "telegram", callback.messageId);
  if (!result.ok) await sendToOwner(result.message.replace(/[<>&]/g, " "));
}

export async function sendPendingList(): Promise<void> {
  const { data } = await db().from("access_requests").select("*").eq("status", "pending").order("created_at").limit(20);
  const rows = (data ?? []) as AccessRequestRow[];
  if (!rows.length) {
    await sendToOwner("No open requests.");
    return;
  }
  for (const row of rows) {
    const messageId = await sendToOwner(requestMessage(row, { waited: waitedText(row.created_at, Date.now()) }), pendingKeyboard(row.id));
    if (messageId) await patch(row.id, { telegram_messages: [...(row.telegram_messages ?? []), messageId] });
  }
}

/** Every five minutes: free stuck claims, send missed notices, remind. */
export async function runAccessRequestJob(): Promise<{ released: number; notified: number; reminded: number }> {
  const now = Date.now();
  const stale = new Date(now - PROCESSING_STALE_MINUTES * 60_000).toISOString();
  const { data: freed } = await db()
    .from("access_requests")
    .update({ status: "pending", last_error: "The last approval was cut off. Tap Approve again." })
    .eq("status", "processing")
    .lt("processing_at", stale)
    .select("id");

  const { data, error } = await db().from("access_requests").select("*").eq("status", "pending").order("created_at").limit(200);
  if (error) throw new Error(error.message);
  let notified = 0;
  let reminded = 0;
  for (const row of (data ?? []) as AccessRequestRow[]) {
    if (notified + reminded >= 20) break;
    if (!row.notified_at) {
      await notifyOwner(row);
      notified += 1;
      continue;
    }
    if (!reminderDue(row, now)) continue;
    const messageId = await sendToOwner(requestMessage(row, { waited: waitedText(row.created_at, now) }), pendingKeyboard(row.id));
    if (!messageId) continue;
    await patch(row.id, {
      reminder_count: row.reminder_count + 1,
      last_reminded_at: new Date(now).toISOString(),
      telegram_messages: [...(row.telegram_messages ?? []), messageId],
    });
    reminded += 1;
  }
  return { released: freed?.length ?? 0, notified, reminded };
}

export async function listAccessRequests(limit = 50): Promise<AccessRequestRow[]> {
  const { data, error } = await db().from("access_requests").select("*").order("created_at", { ascending: false }).limit(limit);
  if (error) throw new Error(error.message);
  return data ?? [];
}
