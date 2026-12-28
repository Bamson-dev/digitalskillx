/**
 * Staging safety guards (pure, no server-only imports so unit tests can
 * import this module directly).
 *
 * On staging:
 * - checkout cannot charge and shows exactly STAGING_PAYMENTS_OFF_MESSAGE;
 * - every email is redirected to STAGING_EMAIL_RECIPIENT only, never to
 *   real students.
 *
 * Staging is detected from APP_ENV / NEXT_PUBLIC_APP_ENV = "staging" or a
 * staging hostname (a "staging" DNS label, e.g. staging.digitalskillx.com
 * or api.staging.digitalskillx.com).
 */

export const STAGING_PAYMENTS_OFF_MESSAGE = "Payments are off on staging";

export const STAGING_EMAIL_RECIPIENT = "Bamzonline01+staging@gmail.com";

export type StagingSignals = {
  appEnv?: string | null;
  publicAppEnv?: string | null;
  /** Hostname or full URL (site URL env values are accepted). */
  hostname?: string | null;
  siteUrl?: string | null;
};

function envIsStaging(value: string | null | undefined): boolean {
  return String(value ?? "").trim().toLowerCase() === "staging";
}

export function hostnameFromValue(value: string | null | undefined): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return raw.toLowerCase().split(":")[0].split("/")[0];
  }
}

export function isStagingHostname(value: string | null | undefined): boolean {
  const host = hostnameFromValue(value).replace(/\.$/, "");
  if (!host) return false;
  return host.split(".").includes("staging");
}

export function isStagingEnvironment(signals: StagingSignals): boolean {
  return (
    envIsStaging(signals.appEnv) ||
    envIsStaging(signals.publicAppEnv) ||
    isStagingHostname(signals.hostname) ||
    isStagingHostname(signals.siteUrl)
  );
}

/**
 * Payments are off when this is staging, or when the Paystack keys are
 * empty (checkout must show the staging message instead of attempting a
 * charge with no keys).
 */
export function paymentsOffOnStaging(args: {
  staging: boolean;
  paystackKeysConfigured: boolean;
}): boolean {
  return args.staging || !args.paystackKeysConfigured;
}

/**
 * Central staging email redirect: on staging every recipient list collapses
 * to the single staging inbox. Off staging the list is returned unchanged.
 */
export function redirectRecipientsForStaging(
  to: string | string[],
  staging: boolean,
): string[] {
  if (staging) return [STAGING_EMAIL_RECIPIENT];
  return (Array.isArray(to) ? to : [to]).map((v) => String(v).trim()).filter(Boolean);
}
