"use client";

import { useRef } from "react";

/** Revoke button with an explicit confirmation step before submitting. */
export function RevokeCertificateButton({
  action,
  certificateId,
  certificateNumber,
}: {
  action: (formData: FormData) => void | Promise<void>;
  certificateId: string;
  certificateNumber: string;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <form
      ref={formRef}
      action={action}
      onSubmit={(e) => {
        if (
          !window.confirm(
            `Revoke certificate ${certificateNumber}? Verification will show it as revoked and PDF downloads will be refused. This is recorded in the audit log.`,
          )
        ) {
          e.preventDefault();
        }
      }}
    >
      <input type="hidden" name="certificate_id" value={certificateId} />
      <button type="submit" className="rounded-md border border-red-300 px-2 py-1 text-xs text-red-700">
        Revoke
      </button>
    </form>
  );
}
