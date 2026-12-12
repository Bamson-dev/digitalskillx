import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { dismissTelegramReminder } from "@/lib/telegram-visibility-server";

/** "I've joined" on the one-time Telegram reminder. */
export async function POST() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false }, { status: 401 });
  try {
    await dismissTelegramReminder(user.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[telegram] reminder dismissal failed", err);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
