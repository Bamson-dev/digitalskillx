/**
 * Pure helpers for the welcome offer and the funnel promo-email
 * deliverability ramp. No I/O here so certification tests can import
 * the real functions.
 */

export const PROMO_BASE_DAILY_CAP = 300;
export const PROMO_MAX_BOUNCE_RATE = 0.02;
export const PROMO_MAX_COMPLAINT_RATE = 0.001;

/**
 * Next daily promo cap from the previous day's cap.
 *
 * Ramps by +50% only when bounce and complaint rates are known and
 * under threshold. Unknown rates (null: no usable feed / too little
 * data) or a breached threshold hold the cap at the 300 base, even if
 * the previous cap had ramped higher.
 */
export function promoDailyCap(
  prevCap: number,
  bounceRate: number | null,
  complaintRate: number | null,
): number {
  const healthy =
    bounceRate !== null &&
    complaintRate !== null &&
    Number.isFinite(bounceRate) &&
    Number.isFinite(complaintRate) &&
    bounceRate < PROMO_MAX_BOUNCE_RATE &&
    complaintRate < PROMO_MAX_COMPLAINT_RATE;
  if (!healthy) return PROMO_BASE_DAILY_CAP;
  const prev = Number.isFinite(prevCap) ? Math.max(prevCap, PROMO_BASE_DAILY_CAP) : PROMO_BASE_DAILY_CAP;
  return Math.floor(prev * 1.5);
}

/**
 * Resolve today's cap from the stored cap state. The stored cap is
 * advanced at most once per Lagos day, by a single +50% step, however
 * many days were missed. First run (no stored day) starts at base.
 */
export function promoCapForToday(args: {
  storedCap: number | null;
  storedDay: string | null;
  todayKey: string;
  bounceRate: number | null;
  complaintRate: number | null;
}): { cap: number; advance: boolean } {
  const stored = args.storedCap ?? PROMO_BASE_DAILY_CAP;
  if (!args.storedDay) return { cap: PROMO_BASE_DAILY_CAP, advance: true };
  if (args.storedDay >= args.todayKey) {
    return { cap: Math.max(stored, 0), advance: false };
  }
  return {
    cap: promoDailyCap(stored, args.bounceRate, args.complaintRate),
    advance: true,
  };
}

/** Africa/Lagos calendar day (YYYY-MM-DD) for a moment. */
export function lagosDayKey(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * UTC instant of Lagos midnight for a YYYY-MM-DD Lagos day key.
 * Lagos is UTC+01:00 year-round (no daylight saving).
 */
export function lagosDayStart(dayKey: string): Date {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) - 60 * 60 * 1000);
}

export function welcomeStep(ageDays: number): number {
  return ageDays >= 6 ? 2 : ageDays >= 3 ? 1 : 0;
}

export function welcomeHiddenUntil(now: Date = new Date()): string {
  return new Date(now.getTime() + 7 * 864e5).toISOString();
}

/** Welcome card audience: students in their first 14 days only. */
export const WELCOME_CARD_MAX_AGE_DAYS = 14;

export function isNewStudent(
  createdAt: string | null | undefined,
  now: Date = new Date(),
  maxAgeDays: number = WELCOME_CARD_MAX_AGE_DAYS,
): boolean {
  if (!createdAt) return false;
  const createdMs = new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs)) return false;
  const ageMs = now.getTime() - createdMs;
  return ageMs >= 0 && ageMs <= maxAgeDays * 864e5;
}
