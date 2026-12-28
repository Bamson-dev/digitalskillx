import "server-only";
import { runtimeEnv } from "@/lib/runtime-env";
import { isStagingEnvironment, STAGING_PAYMENTS_OFF_MESSAGE } from "@/lib/staging-guard";

export { STAGING_PAYMENTS_OFF_MESSAGE };

/**
 * Server-side staging detection from runtime env: APP_ENV /
 * NEXT_PUBLIC_APP_ENV = "staging", or a staging hostname in the configured
 * site URL. Request-host detection for checkout pages is layered on top by
 * callers that have the request headers.
 */
export function isStagingServer(extraHostname?: string | null): boolean {
  return isStagingEnvironment({
    appEnv: runtimeEnv("APP_ENV") ?? process.env.APP_ENV,
    publicAppEnv: runtimeEnv("NEXT_PUBLIC_APP_ENV") ?? process.env.NEXT_PUBLIC_APP_ENV,
    hostname: extraHostname,
    siteUrl:
      runtimeEnv("NEXT_PUBLIC_SITE_URL") ??
      process.env.NEXT_PUBLIC_SITE_URL ??
      runtimeEnv("SITE_URL") ??
      process.env.SITE_URL ??
      runtimeEnv("PUBLIC_SITE_URL") ??
      process.env.PUBLIC_SITE_URL,
  });
}

/** Throw the exact staging message when this deployment is staging. */
export function assertNotStagingForCharge(extraHostname?: string | null): void {
  if (isStagingServer(extraHostname)) {
    throw new Error(STAGING_PAYMENTS_OFF_MESSAGE);
  }
}
