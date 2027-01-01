"use client";
import { useState } from "react";
import { suggestEmailFix } from "@/lib/email-typo";

type Course = { id: string; title: string; visibility?: string };
type Grant = { id: string; email: string; course_titles: string[]; created_at: string };

export function PrivateEnrollClient({ token, courses, recent: initialRecent }: { token: string; courses: Course[]; recent: Grant[] }) {
  const [email, setEmail] = useState(""); const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]); const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null); const [error, setError] = useState("");
  const [recent, setRecent] = useState(initialRecent); const [now] = useState(Date.now());
  const [notice, setNotice] = useState("");
  const suggestion = email ? suggestEmailFix(email.trim()) : null;
  async function call(body: any) {
    const res = await fetch("/api/private-enroll", { method: "POST", headers: { "Content-Type": "application/json", "x-private-enroll-token": token }, body: JSON.stringify(body) });
    const json = await res.json(); if (!res.ok) throw new Error(json.error ?? "Something went wrong."); return json;
  }
  async function submit() {
    setBusy(true); setError(""); setNotice("");
    try { const r = await call({ action: "grant", email, name, courseIds: selected }); setResult(r); if (r.log) setRecent([r.log, ...recent].slice(0, 20)); }
    catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  const clearResult = () => { setResult(null); setEmail(""); setName(""); setSelected([]); };
  if (result) return (<main className="mx-auto max-w-xl px-4 py-8">
    {result.newlyTitles?.length > 0
      ? <h1 className="text-2xl font-bold">Done. {result.email} now has access to: {result.newlyTitles.join(", ")}. Access email sent.</h1>
      : <h1 className="text-2xl font-bold">Already had access to: {(result.alreadyTitles ?? result.titles).join(", ")}</h1>}
    {result.newlyTitles?.length > 0 && result.alreadyTitles?.length > 0 && <p className="mt-4 text-lg">Already had access to: {result.alreadyTitles.join(", ")}</p>}
    <button className="mt-6 w-full rounded-lg bg-red-700 px-6 py-4 text-lg font-bold text-white" onClick={clearResult}>Give another access</button>
    <Recent recent={recent} now={now} call={call} error={error} setError={setError} notice={notice} setNotice={setNotice} setRecent={setRecent} onUndo={clearResult} />
  </main>);
  return (<main className="mx-auto max-w-xl px-4 py-8">
    <h1 className="text-3xl font-bold">Give course access</h1>
    <label className="mt-6 block text-lg font-semibold">Student email<input className="mt-2 w-full rounded-lg border p-4 text-lg" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label>
    {suggestion && <button className="mt-2 text-lg font-semibold text-red-700 underline" onClick={() => setEmail(suggestion)}>Did you mean {suggestion}? Tap to fix.</button>}
    <label className="mt-5 block text-lg font-semibold">Student name<input className="mt-2 w-full rounded-lg border p-4 text-lg" value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" /></label>
    <fieldset className="mt-6"><legend className="text-lg font-semibold">Choose course(s)</legend>
      {courses.map((c) => (<label key={c.id} className="mt-3 flex items-center gap-3 rounded-lg border p-4 text-lg">
        <input className="h-6 w-6" type="checkbox" checked={selected.includes(c.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, c.id] : selected.filter((x) => x !== c.id))} />{c.title}{c.visibility === "draft" ? " (Draft)" : ""}</label>))}
    </fieldset>
    {error && <p className="mt-4 text-lg font-semibold text-red-700" role="alert">{error}</p>}
    <button disabled={busy || !email || !name.trim() || !selected.length} className="mt-6 w-full rounded-lg bg-red-700 px-6 py-4 text-lg font-bold text-white disabled:opacity-50" onClick={submit}>{busy ? "Giving access…" : "Give access and send email"}</button>
    <Recent recent={recent} now={now} call={call} error="" setError={setError} notice={notice} setNotice={setNotice} setRecent={setRecent} onUndo={clearResult} />
  </main>);
}
function Recent({ recent, now, call, error, setError, notice, setNotice, setRecent, onUndo }: any) {
  return (<section className="mt-10"><h2 className="text-xl font-bold">Recent access given</h2>
    {notice && <p className="mt-3 rounded-lg border border-green-700 bg-green-50 p-4 text-lg font-semibold text-green-800" role="status">{notice}</p>}
    {error && <p className="mt-3 text-lg font-semibold text-red-700" role="alert">{error}</p>}
    {recent.map((g: Grant) => (<div key={g.id} className="mt-3 rounded-lg border p-4">
      <p className="text-base">{g.email}<br />{(g.course_titles ?? []).join(", ")}<br />{new Date(g.created_at).toLocaleString("en-GB", { timeZone: "Africa/Lagos" })}</p>
      <div className="mt-2 flex gap-2">
        <button className="rounded border px-4 py-2 font-semibold" onClick={async () => { try { setError(""); await call({ action: "resend", logId: g.id }); setNotice(`Access email resent to ${g.email}.`); } catch (e: any) { setNotice(""); setError(e.message); } }}>Resend email</button>
        {now - new Date(g.created_at).getTime() < 15 * 60_000 && <button className="rounded border px-4 py-2 font-semibold" onClick={async () => { try { setError(""); await call({ action: "undo", logId: g.id }); setRecent(recent.filter((x: Grant) => x.id !== g.id)); setNotice(`Access undone for ${g.email}: ${(g.course_titles ?? []).join(", ")}.`); onUndo?.(); } catch (e: any) { setNotice(""); setError(e.message); } }}>Undo</button>}
      </div></div>))}
  </section>);
}
