"use client";

import { useFormState } from "react-dom";
import {
  connectBotAction,
  decideAction,
  newOwnerLinkAction,
  type AccessState,
} from "@/app/(admin)/admin/(panel)/access-requests/actions";
import { SubmitButton } from "@/components/auth/submit-button";
import { Input, Label } from "@/components/ui/input";

const empty: AccessState = {};

function Feedback({ state }: { state: AccessState }) {
  return (
    <>
      {state.error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{state.error}</p> : null}
      {state.message ? <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{state.message}</p> : null}
      {state.link ? (
        <a href={state.link} target="_blank" rel="noreferrer" className="inline-block rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white">
          Open my bot in Telegram
        </a>
      ) : null}
    </>
  );
}

function botStatus(username: string | null, linked: boolean) {
  if (!username) return "No bot connected. New requests come to your email until you connect one.";
  return linked
    ? `Connected to @${username}. Requests go to your Telegram.`
    : `@${username} is saved. You still need to press Start in Telegram.`;
}

export function AccessBotPanel({ username, linked }: { username: string | null; linked: boolean }) {
  const [saved, connect] = useFormState(connectBotAction, empty);
  const [relink, makeLink] = useFormState(newOwnerLinkAction, empty);
  return (
    <div className="space-y-4">
      <p className="text-sm">{botStatus(username, linked)}</p>
      <form action={connect} className="space-y-3">
        <div>
          <Label htmlFor="botToken">{username ? "Change the bot token" : "Bot token from BotFather"}</Label>
          <Input id="botToken" name="botToken" type="password" autoComplete="off" required />
        </div>
        <Feedback state={saved} />
        <SubmitButton pendingText="Connecting…">Connect bot</SubmitButton>
      </form>
      {username ? (
        <form action={makeLink} className="space-y-3">
          <Feedback state={relink} />
          <SubmitButton variant="outline" pendingText="Making link…">
            {linked ? "Move to another Telegram" : "Get a new Start link"}
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}

export function AccessDecision({ id }: { id: string }) {
  const [state, decide] = useFormState(decideAction, empty);
  return (
    <form action={decide} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      <div className="flex gap-2">
        <SubmitButton name="decision" value="approve" pendingText="Working…">Approve</SubmitButton>
        <SubmitButton name="decision" value="reject" variant="outline" pendingText="Working…">Reject</SubmitButton>
      </div>
      <Feedback state={state} />
    </form>
  );
}
