/** Fake inboxes created by production certification/stress CSVs — they always bounce. */
export function isSyntheticTestRecipient(email: string) {
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at < 0) return false;
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  if (domain !== "digitalskillx.com") return false;
  return /^(cert|csv-cert|stress|paystack-cert|rc-|accept|csv-accept|gate-|mark-complete|course-access)\+/.test(
    local,
  );
}

/**
 * Internal addresses (admin@digitalskillx.com, checkout placeholders,
 * cert/stress inboxes) must never receive customer email. They bounce
 * (relay access denied) and pollute suppression/recovery stats.
 */
export function isInternalRecipient(email: string) {
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at < 0) return false;
  const domain = normalized.slice(at + 1);
  return domain === "digitalskillx.com" || domain.endsWith(".digitalskillx.com");
}
