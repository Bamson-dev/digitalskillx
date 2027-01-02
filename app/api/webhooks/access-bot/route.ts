import { NextResponse, type NextRequest } from "next/server";
import { claimOwnerChat, readBotConfig, replyTo, webhookSecretMatches } from "@/lib/access-bot";
import { handleTap, sendPendingList } from "@/lib/access-requests";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { secureLog } from "@/lib/secure-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Telegram updates for the owner's access bot. Two gates: the secret header
 * Telegram sends back to us, then the linked owner chat. Anyone else who
 * finds the bot can press nothing.
 */
export async function POST(request: NextRequest) {
  const limited = await rateLimitedResponse(request, "webhooks-access-bot", 600);
  if (limited) return limited;
  const config = await readBotConfig();
  if (!webhookSecretMatches(request.headers.get("x-telegram-bot-api-secret-token"), config)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const update = await request.json().catch(() => null);
  try {
    const tap = update?.callback_query;
    if (tap) {
      const isOwner = Boolean(config?.owner_chat_id) && String(tap.from?.id ?? "") === config?.owner_chat_id;
      if (isOwner) {
        await handleTap({ id: String(tap.id), data: tap.data, messageId: tap.message?.message_id });
      }
      return NextResponse.json({ ok: true });
    }
    const message = update?.message;
    // Private chats only, so a group can never become the owner.
    if (message?.chat?.type === "private" && typeof message.text === "string") {
      const chatId = String(message.chat.id);
      const start = /^\/start\s+([0-9a-f]{48})$/.exec(message.text.trim());
      if (start && (await claimOwnerChat(start[1], chatId))) {
        await replyTo(chatId, "Connected. New access requests will come here. Send /pending to see open ones.");
        await sendPendingList();
      } else if (chatId === config?.owner_chat_id) {
        if (message.text.trim().startsWith("/pending")) await sendPendingList();
        else await replyTo(chatId, "You are connected. Send /pending to see open requests.");
      } else {
        await replyTo(chatId, "This is a private bot.");
      }
    }
  } catch (e) {
    // Always 200: a retry from Telegram would repeat the same update.
    secureLog("error", "webhooks/access-bot", "update_failed", { error: e instanceof Error ? e.message : "unknown" });
  }
  return NextResponse.json({ ok: true });
}
