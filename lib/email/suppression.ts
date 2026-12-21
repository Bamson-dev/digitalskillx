import "server-only";
import { createAdminClientAsync } from "@/lib/supabase/admin";

/**
 * Global email suppression (owner directive 2026-12-21): an address that
 * hard-bounced, complained, was provider-suppressed or opted out must not
 * receive any future email — recovery, agency/campaign, access or
 * broadcast-style sends from this app. Two tables hold suppressions:
 * email_suppressions (campaigns/broadcasts) and
 * payment_recovery_suppressions (recovery). Both are checked here, at the
 * single sendEmail choke point, so no caller can bypass them.
 * Fail-open on a lookup error: a database hiccup must not silently block
 * access emails; the provider's own suppression still applies.
 */
export async function filterSuppressedRecipients(
  to: string | string[],
): Promise<{ allowed: string[]; suppressed: string[] }> {
  const recipients = (Array.isArray(to) ? to : [to]).filter(Boolean);
  if (recipients.length === 0) return { allowed: [], suppressed: [] };
  try {
    const admin = await createAdminClientAsync();
    const lowered = recipients.map((r) => r.trim().toLowerCase());
    const [global, recovery] = await Promise.all([
      admin.from("email_suppressions" as never).select("email").in("email", lowered),
      admin.from("payment_recovery_suppressions").select("email").in("email", lowered),
    ]);
    const suppressedSet = new Set<string>();
    for (const row of ((global.data as Array<{ email: string }> | null) ?? [])) {
      suppressedSet.add(String(row.email).trim().toLowerCase());
    }
    for (const row of ((recovery.data as Array<{ email: string }> | null) ?? [])) {
      suppressedSet.add(String(row.email).trim().toLowerCase());
    }
    const allowed: string[] = [];
    const suppressed: string[] = [];
    for (const r of recipients) {
      (suppressedSet.has(r.trim().toLowerCase()) ? suppressed : allowed).push(r);
    }
    return { allowed, suppressed };
  } catch (err) {
    console.warn(
      `[email] suppression lookup failed, sending anyway: ${err instanceof Error ? err.message : "error"}`,
    );
    return { allowed: recipients, suppressed: [] };
  }
}
