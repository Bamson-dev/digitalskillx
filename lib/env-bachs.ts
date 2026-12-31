import "server-only";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { runtimeEnv } from "@/lib/runtime-env";

/**
 * Bachs credentials — runtime env only (Coolify). Unlike Paystack there is
 * no platform_secrets DB fallback: Bachs was integrated after the env-only
 * pattern was established, and the dashboard-issued keys belong in Coolify.
 *
 * - BACHS_SECRET_KEY     — Bearer key for api.bachs.io (or the sandbox key
 *                          when BACHS_API_BASE_URL points at the sandbox).
 * - BACHS_WEBHOOK_SECRET — signing secret of the webhook endpoint created in
 *                          the Bachs dashboard for /api/webhooks/bachs.
 * - BACHS_API_BASE_URL   — optional; defaults to production
 *                          https://api.bachs.io. Sandbox:
 *                          https://sandbox-api.bachs.io.
 */

function normalize(raw: string | null | undefined): string | undefined {
  const value = raw?.trim();
  return value ? value : undefined;
}

export async function getBachsSecretKey(): Promise<string> {
  await bootstrapRuntimeSecrets();
  const key = normalize(runtimeEnv("BACHS_SECRET_KEY")) ?? normalize(process.env.BACHS_SECRET_KEY);
  if (!key) {
    throw new Error(
      "Bachs secret key is not configured. Set BACHS_SECRET_KEY in Coolify (Runtime only) and redeploy.",
    );
  }
  return key;
}

export async function bachsConfigured(): Promise<boolean> {
  await bootstrapRuntimeSecrets();
  return Boolean(normalize(runtimeEnv("BACHS_SECRET_KEY")) ?? normalize(process.env.BACHS_SECRET_KEY));
}

export async function getBachsWebhookSecret(): Promise<string | undefined> {
  await bootstrapRuntimeSecrets();
  return normalize(runtimeEnv("BACHS_WEBHOOK_SECRET")) ?? normalize(process.env.BACHS_WEBHOOK_SECRET);
}

export function bachsApiBaseUrl(): string {
  const raw =
    normalize(runtimeEnv("BACHS_API_BASE_URL")) ?? normalize(process.env.BACHS_API_BASE_URL) ?? normalize(runtimeEnv("BACHS_API_URL")) ?? normalize(process.env.BACHS_API_URL);
  return (raw ?? "https://api.bachs.io").replace(/\/+$/, "");
}
