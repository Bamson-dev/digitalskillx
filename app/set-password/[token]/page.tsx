"use client";
import { useState } from "react";
export default function SetPasswordPage({ params }: { params: { token: string } }) {
  const [password, setPassword] = useState(""); const [msg, setMsg] = useState(""); const [busy, setBusy] = useState(false);
  async function submit() { setBusy(true); const res = await fetch("/api/set-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: params.token, password }) }); const j = await res.json(); setBusy(false); setMsg(res.ok ? "Password set. You can now sign in at digitalskillx.com." : j.error); }
  return (<main className="mx-auto max-w-xl px-4 py-10"><h1 className="text-3xl font-bold">Set your password</h1>
    <label className="mt-6 block text-lg font-semibold">New password<input className="mt-2 w-full rounded-lg border p-4 text-lg" type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
    {msg && <p className="mt-4 text-lg">{msg}</p>}
    <button disabled={busy} className="mt-6 w-full rounded-lg bg-red-700 px-6 py-4 text-lg font-bold text-white" onClick={submit}>Set password and start</button></main>);
}
