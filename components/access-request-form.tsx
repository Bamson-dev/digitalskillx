"use client";

import { useState, type FormEvent } from "react";
import { suggestEmailFix } from "@/lib/email-typo";

type Product = { key: string; title: string; price: string };
const field =
  "mt-2 w-full rounded-lg border border-neutral-300 bg-white p-4 text-lg text-neutral-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand/30";

export function AccessRequestForm({
  products,
  preselected,
  support,
}: {
  products: Product[];
  preselected: string[];
  support: string;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [picked, setPicked] = useState<string[]>(preselected);
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const suggestion = email ? suggestEmailFix(email) : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!picked.length) return setError("Tick what you bought.");
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/access-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, products: picked, website }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) setError(json.error ?? "Something went wrong. Please try again.");
      else {
        setDone(true);
        window.scrollTo(0, 0);
      }
    } catch {
      setError("Your network dropped. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <section className="mt-8 space-y-4 text-lg leading-relaxed text-neutral-700" role="status">
        <h1 className="font-display text-3xl font-bold text-neutral-900">We have your request.</h1>
        <p>
          We will check your payment and email your login to{" "}
          <strong className="break-words text-neutral-900">{email.trim()}</strong>, usually within a few
          hours. If you paid at night, expect it in the morning.
        </p>
        <p>The email comes from DigitalSkillX. Check your spam and promotions folders too.</p>
        <p>
          Nothing after 24 hours? Send your payment receipt to{" "}
          <strong className="break-words text-neutral-900">{support}</strong>.
        </p>
      </section>
    );
  }

  return (
    <form className="mt-8" onSubmit={submit}>
      <h1 className="font-display text-3xl font-bold">Get your access</h1>
      <p className="mt-3 text-lg leading-relaxed text-neutral-700">
        Thank you for paying. Fill this once and we will email your login to you.
      </p>
      <label className="mt-6 block text-lg font-semibold">
        Your full name
        <input className={field} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={100} autoComplete="name" />
      </label>
      <label className="mt-5 block text-lg font-semibold">
        The email you paid with
        <input className={field} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={200} autoComplete="email" inputMode="email" />
      </label>
      {suggestion ? (
        <button type="button" className="mt-2 text-left text-lg font-semibold text-brand underline" onClick={() => setEmail(suggestion)}>
          Did you mean {suggestion}? Tap to fix.
        </button>
      ) : null}
      <fieldset className="mt-6">
        <legend className="text-lg font-semibold">What did you buy? Tick everything you paid for.</legend>
        {products.map((p) => (
          <label key={p.key} className="mt-3 flex cursor-pointer items-center gap-3 rounded-lg border border-neutral-300 p-4 text-lg has-[:checked]:border-brand has-[:checked]:bg-brand-50">
            <input
              type="checkbox"
              className="h-6 w-6 shrink-0 accent-red-600"
              checked={picked.includes(p.key)}
              onChange={(e) => setPicked(e.target.checked ? [...picked, p.key] : picked.filter((k) => k !== p.key))}
            />
            <span>
              {p.title} <span className="whitespace-nowrap text-neutral-600">({p.price})</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="absolute -left-[9999px]" aria-hidden="true">
        <label>
          Website
          <input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
        </label>
      </div>
      {error ? <p className="mt-4 text-lg font-semibold text-red-700" role="alert">{error}</p> : null}
      <button disabled={busy} className="mt-6 w-full rounded-lg bg-brand px-6 py-4 text-lg font-bold text-white disabled:opacity-60">
        {busy ? "Sending…" : "Send me my access"}
      </button>
    </form>
  );
}
