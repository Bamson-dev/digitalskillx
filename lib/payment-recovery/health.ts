import type { Db, RecoveryDeps } from "./engine";

/**
 * Recovery health + alarm (owner directive 2026-12-21).
 * Every cycle records a heartbeat. Alarm email to the owner when:
 *  - no abandoned-payment check for 1 hour (gap since last cycle), or
 *  - emails were due and none sent for 2 hours, or
 *  - Paystack/Resend API errors persist for 30 minutes.
 * Alarms dedupe to at most one per hour. The public health endpoint
 * (app/api/health/recovery) turns stale heartbeats into a 503 so
 * UptimeRobot alerts even if the whole app/job is down.
 */
export const RECOVERY_ALARM_EMAIL = "Bamzonline01@gmail.com";
const HOUR = 3_600_000;

export type RecoveryHealthRow = {
  id: number;
  last_checked_at: string | null;
  last_sent_at: string | null;
  due_since: string | null;
  error_since: string | null;
  last_error: string | null;
  last_alarm_at: string | null;
  last_cycle: Record<string, unknown> | null;
};

export async function loadRecoveryHealth(db: Db): Promise<RecoveryHealthRow | null> {
  const { data } = await db.from("payment_recovery_health").select("*").eq("id", 1).maybeSingle();
  return (data as RecoveryHealthRow | null) ?? null;
}

export async function recordRecoveryCycle(
  db: Db,
  deps: RecoveryDeps,
  cycle: {
    pagePullError?: string | null;
    reconcileOk: boolean;
    messagesOk: boolean;
    due: number;
    sent: number;
    failed: number;
    summary: Record<string, unknown>;
  },
) {
  const now = deps.now();
  const prev = await loadRecoveryHealth(db).catch(() => null);
  const apiError =
    cycle.pagePullError ??
    (!cycle.reconcileOk ? "paystack_verify_failed" : null) ??
    (cycle.failed > 0 && cycle.sent === 0 ? "resend_send_failed" : null);
  const errorSince = apiError ? (prev?.error_since ?? new Date(now).toISOString()) : null;
  const dueSince =
    cycle.due > 0 && cycle.sent === 0 ? (prev?.due_since ?? new Date(now).toISOString()) : null;

  const problems: string[] = [];
  if (prev?.last_checked_at && now - Date.parse(prev.last_checked_at) > HOUR) {
    problems.push(
      `No abandoned payments were checked for over 1 hour (last check ${prev.last_checked_at}).`,
    );
  }
  if (dueSince && now - Date.parse(dueSince) > 2 * HOUR) {
    problems.push(`Recovery emails were due and none were sent for over 2 hours (since ${dueSince}).`);
  }
  if (errorSince && now - Date.parse(errorSince) > 30 * 60_000) {
    problems.push(`Paystack/Resend API errors for over 30 minutes: ${apiError} (since ${errorSince}).`);
  }

  let lastAlarmAt = prev?.last_alarm_at ?? null;
  if (problems.length > 0 && (!lastAlarmAt || now - Date.parse(lastAlarmAt) > HOUR)) {
    const result = await deps.sendEmail({
      to: RECOVERY_ALARM_EMAIL,
      subject: "ALARM: payment recovery needs attention",
      html: `<p>Payment recovery health check failed:</p><ul>${problems
        .map((p) => `<li>${p}</li>`)
        .join("")}</ul><p>Last cycle: ${JSON.stringify(cycle.summary)}</p>`,
      idempotencyKey: `payment-recovery/alarm/${new Date(now).toISOString().slice(0, 13)}`,
      tags: [{ name: "category", value: "payment_recovery_alarm" }],
    }).catch(() => null);
    if (result?.messageId) lastAlarmAt = new Date(now).toISOString();
  }

  await db.from("payment_recovery_health").upsert({
    id: 1,
    last_checked_at: new Date(now).toISOString(),
    last_sent_at: cycle.sent > 0 ? new Date(now).toISOString() : (prev?.last_sent_at ?? null),
    due_since: dueSince,
    error_since: errorSince,
    last_error: apiError,
    last_alarm_at: lastAlarmAt,
    last_cycle: cycle.summary,
    updated_at: new Date(now).toISOString(),
  });
  return { problems, alarmed: problems.length > 0 && lastAlarmAt === new Date(now).toISOString() };
}
