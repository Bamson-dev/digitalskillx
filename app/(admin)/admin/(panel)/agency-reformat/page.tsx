"use client";
import { useState } from "react";
export default function AgencyReformatPage() {
  const [out, setOut] = useState("");
  async function run() {
    setOut("Running...");
    const res = await fetch("/api/admin/agency-reformat", { method: "POST" });
    setOut(`${res.status}\n${await res.text()}`);
  }
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Agency email reformat</h1>
      <button type="button" onClick={run} className="rounded-md bg-red-700 px-4 py-2 font-semibold text-white">
        Reformat Agency Emails 10-35
      </button>
      <pre className="whitespace-pre-wrap text-sm">{out}</pre>
    </div>
  );
}
