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
  bump: {
    title: string;
    priceNgn: number;
    publicPriceNgn: number;
    imageUrl?: string | null;
    pitch?: string | null;
    bullets?: string[];
    worthNgn?: number | null;
  } | null;
  needsDetails: boolean;
  initialEmail: string;
  initialName: string;
  /** Staging / empty Paystack keys: show the staging message, no charge. */
  paymentsOff?: boolean;
  mainPriceUsd?: number|null;
  bumpPriceUsd?: number|null;
  defaultCurrency?: "NGN"|"USD";
};

/** The order bump: one tick adds a second product to the same payment. */
function OrderBump({
  bump,
  checked,
  onChange,
  priceText,
  usd,
}: {
  bump: NonNullable<CheckoutProps["bump"]>;
  checked: boolean;
  onChange: (value: boolean) => void;
  priceText: string;
  usd: boolean;
}) {
  const anchor =
    !usd && bump.publicPriceNgn > bump.priceNgn
      ? `instead of ${formatNgn(bump.publicPriceNgn)}`
      : !usd && bump.worthNgn && bump.worthNgn > bump.priceNgn
        ? `worth ${formatNgn(bump.worthNgn)}`
        : null;
  return (
    <div
      className={`overflow-hidden rounded-xl border-[3px] border-dashed ${checked ? "border-[#14a44d]" : "border-[#d0021b]"} bg-[#fffbe6]`}
    >
      <label className="flex cursor-pointer items-center gap-3 bg-[#ffeb3b] px-4 py-3">
        <span aria-hidden className="animate-pulse text-xl font-black text-[#d0021b]">→</span>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="h-6 w-6 shrink-0 accent-[#14a44d]"
        />
        <span className="text-[15px] font-extrabold uppercase leading-snug text-neutral-900">
          Yes! Add {bump.title} to my order
        </span>
      </label>
      <div className="flex gap-3 p-4">
        {bump.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={bump.imageUrl}
            alt={bump.title}
            width={160}
            height={90}
            className="h-auto w-28 shrink-0 self-start rounded-md object-cover shadow sm:w-36"
          />
        ) : null}
        <div className="min-w-0 text-sm leading-6 text-neutral-800">
          <p>
            <span className="font-bold text-[#d0021b]">Add-on offer: </span>
            {bump.pitch ? <span className="font-semibold">{bump.pitch} </span> : null}
            Tick the box to add it to this payment for just{" "}
            <span className="font-extrabold text-[#d0021b]">{priceText}</span>
            {anchor ? <span className="text-neutral-500"> ({anchor})</span> : null}.
          </p>
          {bump.bullets && bump.bullets.length ? (
            <ul className="mt-2 space-y-1">
              {bump.bullets.slice(0, 3).map((b) => (
                <li key={b} className="flex gap-2">
                  <span className="font-black text-[#14a44d]">✓</span>
                  <span>{b}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="mt-2 text-xs text-neutral-500">
            It opens in your DigitalSkillX dashboard together with your order.
          </p>
        </div>
      </div>
    </div>
  );
}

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
        <OrderBump
          bump={props.bump}
          checked={includeBump}
          onChange={setIncludeBump}
          priceText={currency === "USD" && props.bumpPriceUsd ? `$${props.bumpPriceUsd.toFixed(2)}` : formatNgn(props.bump.priceNgn)}
          usd={currency === "USD" && Boolean(props.bumpPriceUsd)}
        />
      ) : null}

      <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-4 text-sm text-neutral-800">
        <p className="mb-2 font-bold text-neutral-900">Your order</p>
        <div className="flex justify-between gap-3">
          <span>{props.mainTitle}</span>
          <span className="font-semibold">{currency === "USD" && props.mainPriceUsd ? `$${props.mainPriceUsd.toFixed(2)}` : formatNgn(props.mainPriceNgn)}</span>
        </div>
        {includeBump && props.bump ? (
          <div className="mt-1 flex justify-between gap-3">
            <span>{props.bump.title}</span>
            <span className="font-semibold">{currency === "USD" && props.bumpPriceUsd ? `$${props.bumpPriceUsd.toFixed(2)}` : formatNgn(props.bump.priceNgn)}</span>
          </div>
        ) : null}
        <div className="mt-2 flex justify-between gap-3 border-t border-neutral-200 pt-2 text-base font-bold text-neutral-900">
          <span>Total today</span>
          <span>{currency === "USD" ? `$${totalUsd.toFixed(2)}` : formatNgn(total)}</span>
        </div>
      </div>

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
        className="flex min-h-[56px] w-full items-center justify-center rounded-xl border-b-4 border-[#0e7a39] bg-[#14a44d] px-4 text-center text-base font-extrabold uppercase tracking-wide text-white hover:bg-[#129344] disabled:opacity-60"
      >
        {busy ? "Starting secure checkout..." : currency==="USD" ? `Yes! Pay $${totalUsd.toFixed(2)} and get instant access →` : `Yes! Pay ${formatNgn(total)} and get instant access →`}
      </button>
      <p className="text-center text-xs text-neutral-500">
        {currency==="USD"?"Secure checkout. Pay with international card, mobile money or crypto. Instant access in your DigitalSkillX dashboard.":"Secure Paystack checkout. Pay by card, bank transfer or USSD. Instant access in your DigitalSkillX dashboard."}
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
