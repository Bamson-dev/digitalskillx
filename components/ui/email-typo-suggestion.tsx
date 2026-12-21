"use client";

import { suggestEmailFix } from "@/lib/email-typo";

/** Small one-tap fix under an email field: "Did you mean x@gmail.com?" */
export function EmailTypoSuggestion({
  email,
  onAccept,
}: {
  email: string;
  onAccept: (fixed: string) => void;
}) {
  const fixed = suggestEmailFix(email);
  if (!fixed) return null;
  return (
    <p className="mt-1 text-xs text-muted">
      Did you mean{" "}
      <button
        type="button"
        onClick={() => onAccept(fixed)}
        className="font-medium text-brand underline underline-offset-2"
      >
        {fixed}
      </button>
      ? Tap to fix.
    </p>
  );
}
