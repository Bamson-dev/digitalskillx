import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isBotToken, type BotKeyboard } from "@/lib/access-requests-shared";
import { siteUrl } from "@/lib/org";
import { secureLog } from "@/lib/secure-log";
import { isStagingServer } from "@/lib/staging-guard-server";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * The owner's private Telegram bot. The token lives only in the
 * access_bot_config table (service role only); it is never logged, returned
 * to the browser or placed in an error message.
 */
type BotConfig = {
  bot_token: string | null;
  bot_username: string | null;
  webhook_secret: string | null;
  owner_chat_id: string | null;
  link_code_hash: string | null;
  link_code_expires_at: string | null;
};

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

function sameHash(given: string, expectedHash: string | null): boolean {
  if (!given || !expectedHash) return false;
  const a = Buffer.from(sha(given));
  const b = Buffer.from(expectedHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function readBotConfig(): Promise<BotConfig | null> {
  const admin = createAdminClient() as any;
  const { data, error } = await admin.from("access_bot_config").select("*").eq("id", "default").maybeSingle();
  if (error) throw new Error(error.message);
  return data ?? null;
}

async function patchConfig(fields: Partial<BotConfig>) {
  const admin = createAdminClient() as any;
  const { error } = await admin
    .from("access_bot_config")
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq("id", "default");
  if (error) throw new Error(error.message);
}

type TgResult<T> = { ok: true; result: T } | { ok: false; error: string };

async function call<T>(token: string, method: string, body: Record<string, unknown>): Promise<TgResult<T>> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
    if (json?.ok) return { ok: true, result: json.result as T };
    return { ok: false, error: json?.description ?? `HTTP ${res.status}` };
  } catch {
    // The URL holds the token, so the original error is never passed on.
    return { ok: false, error: "Telegram did not answer." };
  }
}

/** Save a BotFather token, register the webhook and return a one-time link. */
export async function connectBot(
  rawToken: string,
): Promise<{ ok: true; link: string } | { ok: false; error: string }> {
  const token = rawToken.trim();
  if (!isBotToken(token)) return { ok: false, error: "That does not look like a BotFather token." };
  const me = await call<{ username: string }>(token, "getMe", {});
  if (!me.ok) return { ok: false, error: `Telegram refused the token: ${me.error}` };
  const secret = randomBytes(32).toString("hex");
  const hook = await call(token, "setWebhook", {
    url: `${siteUrl()}/api/webhooks/access-bot`,
    secret_token: secret,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true,
  });
  if (!hook.ok) return { ok: false, error: `Telegram could not reach the site: ${hook.error}` };
  await patchConfig({
    bot_token: token,
    bot_username: me.result.username,
    webhook_secret: secret,
    owner_chat_id: null,
  });
  return { ok: true, link: await createOwnerLink(me.result.username) };
}

/** One-time link, 30 minutes. Opening it in Telegram makes that chat the owner. */
export async function createOwnerLink(username: string): Promise<string> {
  const code = randomBytes(24).toString("hex");
  await patchConfig({
    link_code_hash: sha(code),
    link_code_expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  });
  return `https://t.me/${username}?start=${code}`;
}

export async function claimOwnerChat(code: string, chatId: string): Promise<boolean> {
  const config = await readBotConfig();
  if (!config?.link_code_expires_at || new Date(config.link_code_expires_at).getTime() < Date.now()) return false;
  if (!sameHash(code, config.link_code_hash)) return false;
  await patchConfig({ owner_chat_id: chatId, link_code_hash: null, link_code_expires_at: null });
  return true;
}

export function webhookSecretMatches(given: string | null, config: BotConfig | null): boolean {
  if (!config?.webhook_secret) return false;
  return sameHash(given ?? "", sha(config.webhook_secret));
}

/** Send to the owner. Returns the message id, or null when it did not go out. */
export async function sendToOwner(text: string, keyboard?: BotKeyboard): Promise<number | null> {
  if (isStagingServer()) return null;
  const config = await readBotConfig();
  if (!config?.bot_token || !config.owner_chat_id) return null;
  const sent = await call<{ message_id: number }>(config.bot_token, "sendMessage", {
    chat_id: config.owner_chat_id,
    text,
    parse_mode: "HTML",
    ...(keyboard ? { reply_markup: keyboard } : {}),
  });
  if (!sent.ok) {
    secureLog("error", "access-bot", "send_failed", { error: sent.error });
    return null;
  }
  return sent.result.message_id;
}

export async function editOwnerMessage(messageId: number, text: string, keyboard: BotKeyboard): Promise<void> {
  if (isStagingServer()) return;
  const config = await readBotConfig();
  if (!config?.bot_token || !config.owner_chat_id) return;
  await call(config.bot_token, "editMessageText", {
    chat_id: config.owner_chat_id,
    message_id: messageId,
    text,
    parse_mode: "HTML",
    reply_markup: keyboard,
  });
}

export async function answerTap(callbackId: string, text: string): Promise<void> {
  const config = await readBotConfig();
  if (!config?.bot_token) return;
  await call(config.bot_token, "answerCallbackQuery", { callback_query_id: callbackId, text });
}

export async function replyTo(chatId: string, text: string): Promise<void> {
  const config = await readBotConfig();
  if (!config?.bot_token) return;
  await call(config.bot_token, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML" });
}
