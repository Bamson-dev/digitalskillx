"use server";

import { revalidatePath } from "next/cache";
import { connectBot, createOwnerLink, readBotConfig } from "@/lib/access-bot";
import { approveRequest, rejectRequest } from "@/lib/access-requests";
import { logAudit } from "@/lib/audit";
import { requireAdmin } from "@/lib/auth";

export type AccessState = { error?: string; message?: string; link?: string };
const PATH = "/admin/access-requests";

export async function connectBotAction(_prev: AccessState, formData: FormData): Promise<AccessState> {
  await requireAdmin();
  const result = await connectBot(String(formData.get("botToken") ?? ""));
  if (!result.ok) return { error: result.error };
  await logAudit({ action: "access_bot_connected" });
  revalidatePath(PATH);
  return { message: "Bot saved. Open the link below and press Start in Telegram.", link: result.link };
}

export async function newOwnerLinkAction(): Promise<AccessState> {
  await requireAdmin();
  const config = await readBotConfig();
  if (!config?.bot_token || !config.bot_username) return { error: "Connect the bot first." };
  return {
    message: "Open this link and press Start. It works once, for 30 minutes.",
    link: await createOwnerLink(config.bot_username),
  };
}

export async function decideAction(_prev: AccessState, formData: FormData): Promise<AccessState> {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const decision = formData.get("decision");
  if (decision !== "approve" && decision !== "reject") return { error: "Choose Approve or Reject." };
  const result = decision === "approve" ? await approveRequest(id, "admin") : await rejectRequest(id, "admin");
  await logAudit({ action: `access_request_${decision}`, targetType: "access_request", targetId: id });
  revalidatePath(PATH);
  return result.ok ? { message: result.message } : { error: result.message };
}
