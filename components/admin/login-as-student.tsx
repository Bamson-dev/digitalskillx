"use client";
import { useState } from "react";

export function LoginAsStudentBox({ studentId }: { studentId?: string }) {
  const [email, setEmail] = useState("");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function start(payload: { email?: string; studentId?: string }) {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/impersonate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.ok) {
        window.open(data.redirect, "_blank");
        setSuggestions([]);
      } else {
        setSuggestions(data.suggestions ?? []);
      }
    } finally {
      setBusy(false);
    }
  }

  if (studentId) {
    return (
      <button type="button" disabled={busy} onClick={() => start({ studentId })}
        className="rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white">
        Log in as student
      </button>
    );
  }
  return (
    <div className="rounded-lg border p-4">
      <label className="block text-sm font-semibold">Log in as student</label>
      <input
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") start({ email }); }}
        placeholder="Student email, then press Enter"
        className="mt-2 w-full rounded-md border px-3 py-2"
      />
      {suggestions.length > 0 && (
        <div className="mt-2 text-sm">
          <p>No account with that exact email. Closest matches:</p>
          {suggestions.map((s) => (
            <button key={s} type="button" onClick={() => start({ email: s })}
              className="mr-2 mt-1 rounded-md border px-2 py-1">{s}</button>
          ))}
        </div>
      )}
    </div>
  );
}
