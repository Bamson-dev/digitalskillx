"use client";

import { useEffect, useState } from "react";
import { Check, Link2 } from "lucide-react";

/** Copy the public verification link to the clipboard. */
export function CopyVerifyLinkButton({ verifyUrl }: { verifyUrl: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(verifyUrl);
      setCopied(true);
    } catch {
      window.prompt("Copy this verification link:", verifyUrl);
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="inline-flex items-center gap-2 rounded-lg border border-app px-4 py-2 text-sm font-semibold"
    >
      {copied ? <Check className="h-4 w-4 text-green-600" /> : <Link2 className="h-4 w-4" />}
      {copied ? "Link copied" : "Copy verification link"}
    </button>
  );
}
