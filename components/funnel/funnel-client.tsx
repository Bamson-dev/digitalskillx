"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { formatNgn } from "@/lib/funnel/core";
import { STAGING_PAYMENTS_OFF_MESSAGE } from "@/lib/staging-guard";


/** Real countdown to the end of a launch window. */
export function LaunchCountdown({ endsAt }: { endsAt: string }) {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setLeft(new Date(endsAt).getTime() - Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [endsAt]);
  if (left === null) return null;
  if (left <= 0) return <span>Launch price ended. Student price now applies.</span>;
  const totalSeconds = Math.floor(left / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    <span>
      Launch price ends in {days > 0 ? `${days}d ` : ""}
      {pad(hours)}:{pad(minutes)}:{pad(seconds)}
    </span>
  );
}

type CheckoutProps = {
  productKey: string | null;
  bundle: boolean;
  surface: string;
  mainTitle: string;
  mainPriceNgn: number;
  bump: { title: string; priceNgn: number; publicPriceNgn: number } | null;
  needsDetails: boolean;
  initialEmail: string;
  initialName: string;
  /** Staging / empty Paystack keys: show the staging message, no charge. */
  paymentsOff?: boolean;
  mainPriceUsd?: number|null;
  bumpPriceUsd?: number|null;
  defaultCurrency?: "NGN"|"USD";
};

/** Checkout with the order bump tick box directly above the pay button. */
export function FunnelCheckoutForm(props: CheckoutProps) {
  const [includeBump, setIncludeBump] = useState(false);
  const [email, setEmail] = useState(props.initialEmail);
  const [fullName, setFullName] = useState(props.initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currency,setCurrency]=useState<"NGN"|"USD">(props.defaultCurrency??"NGN");useEffect(()=>{try{const q=new URLSearchParams(location.search).get("currency");if(q==="USD"||q==="NGN"){setCurrency(q);localStorage.setItem("dsx_currency",q);return;}const v=localStorage.getItem("dsx_currency");if(v==="USD"||v==="NGN")setCurrency(v)}catch{}},[]);
  const total = props.mainPriceNgn + (includeBump && props.bump ? props.bump.priceNgn : 0);
  const totalUsd = (props.mainPriceUsd??0) + (includeBump ? (props.bumpPriceUsd??0) : 0);

  async function pay() {
    if (props.paymentsOff) {
      setError(STAGING_PAYMENTS_OFF_MESSAGE);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/funnel/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          product: props.productKey,
          bundle: props.bundle,
          includeBump,
          surface: props.surface,
          email,
          fullName,
          currency,
        }),
      });
      const json = (await res.json()) as { authorizationUrl?: string; error?: string };
      if (!res.ok || !json.authorizationUrl) {
        throw new Error(json.error ?? "Checkout could not start.");
      }
      window.location.href = json.authorizationUrl;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Checkout could not start.");
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-2" role="group" aria-label="Currency">
        {(["NGN","USD"] as const).map(c=><button key={c} type="button" onClick={()=>{setCurrency(c);try{localStorage.setItem("dsx_currency",c)}catch{}}} className={`rounded-lg border px-3 py-2 text-sm font-bold ${currency===c?"bg-[#C00000] text-white":"bg-white"}`}>{c==="NGN"?"Pay in Naira (₦)":"Pay in Dollars ($)"}</button>)}
      </div>
      {props.needsDetails ? (
        <div className="space-y-3">
          <label className="block text-sm font-medium text-neutral-800">
            Full name
            <input
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="mt-1 h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm"
              autoComplete="name"
            />
          </label>
          <label className="block text-sm font-medium text-neutral-800">
            Email address
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              className="mt-1 h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm"
              autoComplete="email"
            />
          </label>
        </div>
      ) : null}

      {props.bump ? (
        <label className="flex cursor-pointer items-start gap-3 rounded-xl border-2 border-dashed border-[#C00000]/50 bg-red-50 p-4">
          <input
            type="checkbox"
            checked={includeBump}
            onChange={(e) => setIncludeBump(e.target.checked)}
            className="mt-1 h-5 w-5 shrink-0 accent-[#C00000]"
          />
          <span className="text-sm text-neutral-800">
            <span className="font-bold">Yes, add {props.bump.title} to my order</span> for{" "}
            <span className="font-bold text-[#C00000]">{currency==="USD"&&props.bumpPriceUsd?`$${props.bumpPriceUsd.toFixed(2)}`:formatNgn(props.bump.priceNgn)}</span>
            {props.bump.publicPriceNgn > props.bump.priceNgn ? (
              <>
                {" "}
                instead of{" "}
                <span className="line-through">{currency==="USD"&&props.bumpPriceUsd?`$${props.bumpPriceUsd.toFixed(2)}`:formatNgn(props.bump.publicPriceNgn)}</span>
              </>
            ) : null}
            . It is added to this same payment, and access is granted as soon as payment is
            confirmed.
          </span>
        </label>
      ) : null}

      {props.paymentsOff ? (
        <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
          {STAGING_PAYMENTS_OFF_MESSAGE}
        </p>
      ) : error ? (
        <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
          {error}
        </p>
      ) : null}

      <button
        type="button"
        onClick={pay}
        disabled={busy || props.paymentsOff}
        className="flex h-12 w-full items-center justify-center rounded-lg bg-[#C00000] text-base font-bold text-white hover:bg-[#a30000] disabled:opacity-60"
      >
        {busy ? "Starting secure checkout..." : currency==="USD" ? `Pay $${totalUsd.toFixed(2)} now` : `Pay ${formatNgn(total)} now`}
      </button>
      <p className="text-center text-xs text-neutral-500">
        {currency==="USD"?"Pay with international card, mobile money or crypto. Instant access in your DigitalSkillX dashboard.":"Secure Paystack checkout. Pay by card, bank transfer or USSD. Your details are filled in"}
        for you.
      </p>
    </div>
  );
}

export function UpsellActions({
  sessionId,
  priceNgn,
  oneClick,
  cardLast4,
}: {
  sessionId: string;
  priceNgn: number;
  oneClick: boolean;
  cardLast4: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(action: "accept" | "decline") {
    setBusy(action);
    setError(null);
    try {
      const res = await fetch("/api/funnel/upsell", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ sessionId, action }),
      });
      const json = (await res.json()) as {
        authorizationUrl?: string;
        done?: boolean;
        next?: string;
        stage?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(json.error ?? "Something went wrong.");
      if (json.authorizationUrl) {
        window.location.href = json.authorizationUrl;
        return;
      }
      if (json.stage === "downsell") {
        router.refresh();
        setBusy(null);
        return;
      }
      window.location.href = json.next ?? "/dashboard";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      {error ? (
        <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        onClick={() => act("accept")}
        disabled={busy !== null}
        className="flex h-12 w-full items-center justify-center rounded-lg bg-[#C00000] text-base font-bold text-white hover:bg-[#a30000] disabled:opacity-60"
      >
        {busy === "accept"
          ? "Processing..."
          : oneClick && cardLast4
            ? `Yes, add it for ${formatNgn(priceNgn)} on my card ending ${cardLast4}`
            : `Yes, add it for ${formatNgn(priceNgn)}`}
      </button>
      {oneClick && cardLast4 ? (
        <p className="text-center text-xs text-neutral-500">
          One tap charges the card ending {cardLast4} that you just paid with. Nothing is charged
          unless you tap the button above.
        </p>
      ) : (
        <p className="text-center text-xs text-neutral-500">
          You will go to a secure Paystack checkout with your details filled in. Pay by card, bank
          transfer or USSD. Nothing is charged unless you complete that checkout.
        </p>
      )}
      <button
        type="button"
        onClick={() => act("decline")}
        disabled={busy !== null}
        className="flex h-11 w-full items-center justify-center rounded-lg border border-neutral-300 text-sm font-semibold text-neutral-700 hover:border-neutral-500 disabled:opacity-60"
      >
        {busy === "decline" ? "One moment..." : "No thanks"}
      </button>
    </div>
  );
}

/** Slim lesson offer card below the video. Close stays closed per product. */
export function LessonOfferCard({
  title,
  priceNgn,
  publicPriceNgn,
  href,
  targetType,
  targetId,
  sourceType,
  sourceId,
}: {
  title: string;
  priceNgn: number;
  publicPriceNgn: number;
  href: string;
  targetType: string;
  targetId: string;
  sourceType: string;
  sourceId: string;
}) {
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  async function close() {
    setClosed(true);
    try {
      await fetch("/api/funnel/dismiss", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ targetType, targetId, sourceType, sourceId }),
      });
    } catch {
      // The card is already hidden for this view.
    }
  }
  return (
    <aside className="relative flex flex-col gap-2 border border-neutral-200 bg-neutral-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
      <p className="pr-8 text-sm text-neutral-800">
        <span className="font-semibold">Student offer:</span> {title} for{" "}
        <span className="font-bold text-[#C00000]">{formatNgn(priceNgn)}</span>
        {publicPriceNgn > priceNgn ? (
          <>
            {" "}
            instead of <span className="line-through">{formatNgn(publicPriceNgn)}</span>
          </>
        ) : null}
        .
      </p>
      <a
        href={href}
        className="inline-flex h-10 shrink-0 items-center justify-center rounded-lg bg-[#C00000] px-4 text-sm font-bold text-white hover:bg-[#a30000]"
      >
        Get it at student price
      </a>
      <button
        type="button"
        onClick={close}
        aria-label="Close this offer"
        className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-200"
      >
        <X className="h-4 w-4" />
      </button>
    </aside>
  );
}

export function StopSalesForm({ initialEmail }: { initialEmail: string }) {
  const [email, setEmail] = useState(initialEmail);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/funnel/opt-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error ?? "Could not save that.");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that.");
    } finally {
      setBusy(false);
    }
  }
  if (done) {
    return (
      <p className="rounded-lg border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-900">
        Done. Sales emails to {email} have stopped. Your course access and account emails
        continue as normal.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <label className="block text-sm font-medium text-neutral-800">
        Email address
        <input
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          type="email"
          className="mt-1 h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm"
        />
      </label>
      {error ? <p className="text-sm text-red-800">{error}</p> : null}
      <button
        type="button"
        onClick={submit}
        disabled={busy}
        className="flex h-11 w-full items-center justify-center rounded-lg bg-neutral-900 text-sm font-bold text-white disabled:opacity-60"
      >
        {busy ? "Saving..." : "Stop sales emails"}
      </button>
    </div>
  );
}
