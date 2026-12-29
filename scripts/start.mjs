#!/usr/bin/env node
/**
 * Production start wrapper for Coolify/Docker.
 * Applies tracked migrations, prepares payment recovery integrations, then
 * launches Next.js and its database-coordinated recovery scheduler.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureResendRecoveryWebhook } from "./payment-recovery-bootstrap.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const allowedNodeEnv = new Set(["production", "development", "test"]);

const RUNTIME_KEYS = [
  "YOUTUBE_API_KEY",
  "DEEPSEEK_API_KEY",
  "DEEPSEEK_MODEL",
  "PAYSTACK_SECRET_KEY",
  "PAYSTACK_USD_ENABLED",
  "ZEPTOMAIL_SMTP_HOST",
  "ZEPTOMAIL_SMTP_PORT",
  "ZEPTOMAIL_SMTP_USER",
  "ZEPTOMAIL_SMTP_PASSWORD",
  "ZEPTOMAIL_FROM_EMAIL",
  "ZEPTOMAIL_FROM_NAME",
  "EMAIL_PROVIDER",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
  "RESEND_FROM_NAME",
  "RESEND_WEBHOOK_SECRET",
  "PAYMENT_RECOVERY_ENABLED",
  "CRON_SECRET",
  "LEADTHUR_PAYSTACK_WEBHOOK_URL",
  "LEADTHUR_HEALTH_URL",
];

function readEnv(name) {
  const value = process.env[name];
  return typeof value === "string" ? value.trim() : "";
}

function secretStatus(name) {
  return readEnv(name) ? "ok" : "missing";
}

function runtimeTargets() {
  return ["/tmp/digitalskillx-runtime-env.json"];
}

function writeRuntimeEnvFile() {
  const payload = {};
  for (const key of RUNTIME_KEYS) {
    const value = readEnv(key);
    if (value) payload[key] = value;
  }
  const target = runtimeTargets()[0];
  writeFileSync(target, JSON.stringify(payload), { mode: 0o600 });
  chmodSync(target, 0o600);
  process.env.DIGITALSKILLX_RUNTIME_ENV_FILE = target;
}

/** Load missing integration keys from platform_secrets straight from PostgreSQL at boot. */
async function enrichSecretsFromDatabase() {
  const databaseUrl = readEnv("DATABASE_URL");
  if (!databaseUrl) {
    console.log("[digitalskillx] Skipping DB secret enrichment (DATABASE_URL is not set)");
    return;
  }
  let client;
  try {
    const pg = (await import("pg")).default;
    client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 3_000 });
    await client.connect();
    const res = await client.query(
      "select youtube_api_key, deepseek_api_key, paystack_secret_key, zeptomail_smtp_password from public.platform_secrets where id = 'default' limit 1",
    );
    const row = res.rows[0];
    if (row) {
      const paystackDbKey = row.paystack_secret_key;
      if (
        typeof paystackDbKey === "string" &&
        paystackDbKey.trim() &&
        !(paystackDbKey.includes("PASTE_") && paystackDbKey.includes("_HERE"))
      ) {
        // The app's integration-secret cache gives platform_secrets priority over env.
        // Mirror that exact precedence so the live-key safety check validates the key
        // that checkout and payment verification will actually use.
        process.env.PAYSTACK_SECRET_KEY = paystackDbKey.trim();
        console.log("[digitalskillx] Loaded PAYSTACK_SECRET_KEY from platform_secrets");
      }

      const dbFallbacks = {
        YOUTUBE_API_KEY: row.youtube_api_key,
        DEEPSEEK_API_KEY: row.deepseek_api_key,
        ZEPTOMAIL_SMTP_PASSWORD: row.zeptomail_smtp_password,
      };
      for (const [envKey, dbValue] of Object.entries(dbFallbacks)) {
        if (!readEnv(envKey) && typeof dbValue === "string" && dbValue.trim()) {
          if (dbValue.includes("PASTE_") && dbValue.includes("_HERE")) continue;
          process.env[envKey] = dbValue.trim();
          console.log("[digitalskillx] Loaded " + envKey + " from platform_secrets");
        }
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[digitalskillx] Could not enrich secrets from database: " + message);
  } finally {
    await client?.end().catch(() => undefined);
  }
}

/** Run the repository's checksum-tracked, advisory-locked migration runner. */
function runDatabaseMigrations() {
  if (!readEnv("DATABASE_URL")) {
    console.warn("[digitalskillx] Database migrations skipped: DATABASE_URL is missing");
    return false;
  }
  console.log("[digitalskillx] Applying pending database migrations before application startup");
  const result = spawnSync(process.execPath, [join(root, "scripts/db-migrate.mjs")], {
    cwd: root,
    env: process.env,
    stdio: "inherit",
    timeout: 240_000,
  });
  if (result.error) {
    console.error("[digitalskillx] Database migration runner could not start:", result.error.message);
    return false;
  }
  if (result.status !== 0) {
    console.error("[digitalskillx] Database migration runner failed (exit " +
      (result.status ?? "unknown") + "); payment recovery remains disabled");
    return false;
  }
  console.log("[digitalskillx] Database migrations are up to date");
  return true;
}

function isTruthy(value) {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

/** Serialize Resend webhook creation across simultaneous application replicas. */
async function ensureResendWebhookWithLock() {
  const pg = (await import("pg")).default;
  const client = new pg.Client({
    connectionString: readEnv("DATABASE_URL"),
    connectionTimeoutMillis: 10_000,
    query_timeout: 10_000,
  });
  let locked = false;
  try {
    await client.connect();
    const deadline = Date.now() + 120_000;
    while (!locked && Date.now() < deadline) {
      const result = await client.query(
        "select pg_try_advisory_lock($1::integer, $2::integer) as locked",
        [7_265_004, 1],
      );
      locked = result.rows[0]?.locked === true;
      if (!locked) await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    if (!locked) throw new Error("Resend webhook setup lock could not be acquired");
    // Webhook management uses the dedicated Full access key when configured;
    // RESEND_API_KEY (sending) is only the fallback. Names only, never values.
    const webhookApiKey = readEnv("RESEND_WEBHOOK_API_KEY");
    console.log(
      "[digitalskillx] Resend webhook management key source: " +
        (webhookApiKey ? "RESEND_WEBHOOK_API_KEY" : "RESEND_API_KEY (fallback)"),
    );
    return await ensureResendRecoveryWebhook({
      apiKey: readEnv("RESEND_API_KEY"),
      webhookApiKey,
      endpoint: "https://www.digitalskillx.com/api/webhooks/resend",
    });
  } finally {
    if (locked) {
      await client.query(
        "select pg_advisory_unlock($1::integer, $2::integer)",
        [7_265_004, 1],
      ).catch(() => undefined);
    }
    await client.end().catch(() => undefined);
  }
}

/** Enable recovery only after migrations and all payment/email integrations are ready. */
async function configurePaymentRecovery(migrationsReady) {
  // Capture the operator's configured value BEFORE overwriting it below:
  // PAYMENT_RECOVERY_ENABLED is the documented operator pause switch, so an
  // explicit non-truthy value (0/false/no/off) must hold the pause instead of
  // being silently replaced by the auto-enable path.
  const operatorSetting = readEnv("PAYMENT_RECOVERY_ENABLED");
  process.env.PAYMENT_RECOVERY_ENABLED = "false";
  delete process.env.RESEND_WEBHOOK_SECRET;

  if (isTruthy(readEnv("PAYMENT_RECOVERY_FORCE_DISABLED"))) {
    console.log("[digitalskillx] Payment recovery is paused by PAYMENT_RECOVERY_FORCE_DISABLED");
    return false;
  }
  if (operatorSetting && !isTruthy(operatorSetting)) {
    console.log(
      "[digitalskillx] Payment recovery is paused by PAYMENT_RECOVERY_ENABLED=" +
        operatorSetting +
        " (operator setting)",
    );
    return false;
  }
  if (!migrationsReady) {
    console.warn("[digitalskillx] Payment recovery is disabled because database migrations did not complete");
    return false;
  }

  const required = ["DATABASE_URL", "CRON_SECRET", "PAYSTACK_SECRET_KEY", "RESEND_API_KEY"];
  const missing = required.filter((key) => {
    const value = readEnv(key);
    return !value || (key === "CRON_SECRET" && value === "generate-a-long-random-string");
  });
  if (missing.length) {
    console.warn("[digitalskillx] Payment recovery is disabled; missing runtime values: " + missing.join(", "));
    return false;
  }

  if (!readEnv("PAYSTACK_SECRET_KEY").startsWith("sk_live_")) {
    console.warn("[digitalskillx] Payment recovery is disabled because PAYSTACK_SECRET_KEY is not a live Paystack key");
    return false;
  }

  if (!readEnv("RESEND_FROM_EMAIL")) {
    process.env.RESEND_FROM_EMAIL = readEnv("ZEPTOMAIL_FROM_EMAIL") || "courses@digitalskillx.com";
  }

  try {
    const webhook = await ensureResendWebhookWithLock();
    process.env.RESEND_WEBHOOK_SECRET = webhook.signingSecret;
    process.env.PAYMENT_RECOVERY_ENABLED = "true";
    console.log("[digitalskillx] Resend recovery webhook ready (" +
      (webhook.created ? "created" : "existing and reconciled") + "); payment recovery enabled");
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown setup error";
    console.warn("[digitalskillx] Payment recovery remains disabled; Resend webhook setup failed: " + message);
    return false;
  }
}

async function main() {
  const rawNodeEnv = process.env.NODE_ENV ?? "";
  if (!allowedNodeEnv.has(rawNodeEnv)) {
    console.warn(
      "[digitalskillx] Non-standard NODE_ENV=\"" + (rawNodeEnv || "(empty)") +
        "\"; forcing production for Next.js",
    );
    process.env.NODE_ENV = "production";
  }

  // Complete setup before Next.js starts so both processes receive the same
  // runtime secret set. Any setup failure leaves the website available but
  // keeps payment recovery off.
  const migrationsReady = process.env.NODE_ENV === "production" ? runDatabaseMigrations() : false;
  await enrichSecretsFromDatabase();
  const recoveryEnabled =
    process.env.NODE_ENV === "production" && (await configurePaymentRecovery(migrationsReady));

  writeRuntimeEnvFile();

  console.log("[digitalskillx] Startup env check:");
  console.log("  cwd=" + process.cwd());
  console.log("  appRoot=" + root);
  console.log("  NODE_ENV=" + process.env.NODE_ENV);
  console.log("  DATABASE_URL=" + secretStatus("DATABASE_URL"));
  console.log("  YOUTUBE_API_KEY=" + secretStatus("YOUTUBE_API_KEY"));
  console.log("  DEEPSEEK_API_KEY=" + secretStatus("DEEPSEEK_API_KEY"));
  console.log("  PAYSTACK_SECRET_KEY=" + secretStatus("PAYSTACK_SECRET_KEY"));
  console.log("  EMAIL_PROVIDER=" + (readEnv("EMAIL_PROVIDER") || "(resend)"));
  console.log("  RESEND_API_KEY=" + secretStatus("RESEND_API_KEY"));
  console.log("  RESEND_WEBHOOK_API_KEY=" + secretStatus("RESEND_WEBHOOK_API_KEY"));
  console.log("  RESEND_FROM_EMAIL=" + (readEnv("RESEND_FROM_EMAIL") ? "set" : "missing"));
  console.log("  PAYMENT_RECOVERY_ENABLED=" + readEnv("PAYMENT_RECOVERY_ENABLED"));

  const nextBin = join(root, "node_modules", "next", "dist", "bin", "next");
  const fallbackBin = join(root, "node_modules", ".bin", "next");
  const command = existsSync(nextBin) ? nextBin : fallbackBin;
  const preload = join(root, "scripts/runtime-env-preload.cjs");

  const app = spawn(process.execPath, ["-r", preload, command, "start"], {
    cwd: root,
    env: process.env,
    stdio: "inherit",
  });

  let scheduler = null;
  let purchaseScheduler = null;
  let funnelScheduler = null;
  let accessScheduler = null;
  let stopping = false;
  let restartScheduled = false;
  let purchaseRestartScheduled = false;
  let funnelRestartScheduled = false;
  let accessRestartScheduled = false;

  const stopChild = (child, signal = "SIGTERM") => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill(signal);
  };

  const startScheduler = () => {
    if (!recoveryEnabled || stopping || app.exitCode !== null || app.signalCode !== null) return;
    scheduler = spawn(process.execPath, [join(root, "scripts/payment-recovery-scheduler.mjs")], {
      cwd: root,
      env: process.env,
      stdio: "inherit",
    });

    const scheduleRestart = () => {
      if (stopping || restartScheduled || app.exitCode !== null || app.signalCode !== null) return;
      restartScheduled = true;
      console.error("[digitalskillx] Payment recovery scheduler stopped; restarting it in 10 seconds");
      setTimeout(() => {
        restartScheduled = false;
        startScheduler();
      }, 10_000).unref();
    };

    scheduler.on("error", (err) => {
      console.error("[digitalskillx] Could not start payment recovery scheduler:", err.message);
      scheduleRestart();
    });
    scheduler.on("exit", (code) => {
      if (!stopping && app.exitCode === null && app.signalCode === null) {
        console.error("[digitalskillx] Payment recovery scheduler exited with code " + (code ?? "unknown"));
        scheduleRestart();
      }
    });
  };

  if (recoveryEnabled) startScheduler();

  // Purchase email delivery monitoring runs unconditionally in production:
  // it is the safety net that keeps a paid student's access email from being
  // lost silently. The scheduler itself no-ops without DATABASE_URL/CRON_SECRET.
  const startPurchaseScheduler = () => {
    if (stopping || app.exitCode !== null || app.signalCode !== null) return;
    purchaseScheduler = spawn(process.execPath, [join(root, "scripts/purchase-email-scheduler.mjs")], {
      cwd: root,
      env: process.env,
      stdio: "inherit",
    });

    const schedulePurchaseRestart = () => {
      if (stopping || purchaseRestartScheduled || app.exitCode !== null || app.signalCode !== null) return;
      purchaseRestartScheduled = true;
      console.error("[digitalskillx] Purchase email scheduler stopped; restarting it in 10 seconds");
      setTimeout(() => {
        purchaseRestartScheduled = false;
        startPurchaseScheduler();
      }, 10_000).unref();
    };

    purchaseScheduler.on("error", (err) => {
      console.error("[digitalskillx] Could not start purchase email scheduler:", err.message);
      schedulePurchaseRestart();
    });
    purchaseScheduler.on("exit", (code) => {
      if (!stopping && app.exitCode === null && app.signalCode === null) {
        console.error("[digitalskillx] Purchase email scheduler exited with code " + (code ?? "unknown"));
        schedulePurchaseRestart();
      }
    });
  };

  if (process.env.NODE_ENV === "production") startPurchaseScheduler();

  // Student funnel sales emails run inside the container every six hours;
  // the engine itself enforces one sales email per student per two days.
  const startFunnelScheduler = () => {
    if (stopping || app.exitCode !== null || app.signalCode !== null) return;
    funnelScheduler = spawn(process.execPath, [join(root, "scripts/funnel-email-scheduler.mjs")], {
      cwd: root,
      env: process.env,
      stdio: "inherit",
    });
    const scheduleFunnelRestart = () => {
      if (stopping || funnelRestartScheduled || app.exitCode !== null || app.signalCode !== null) return;
      funnelRestartScheduled = true;
      console.error("[digitalskillx] Funnel email scheduler stopped; restarting it in 10 seconds");
      setTimeout(() => {
        funnelRestartScheduled = false;
        startFunnelScheduler();
      }, 10_000).unref();
    };
    funnelScheduler.on("error", (err) => {
      console.error("[digitalskillx] Could not start funnel email scheduler:", err.message);
      scheduleFunnelRestart();
    });
    funnelScheduler.on("exit", (code) => {
      if (!stopping && app.exitCode === null && app.signalCode === null) {
        console.error("[digitalskillx] Funnel email scheduler exited with code " + (code ?? "unknown"));
        scheduleFunnelRestart();
      }
    });
  };

  if (process.env.NODE_ENV === "production") startFunnelScheduler();

  // Access safety net runs unconditionally in production: every five
  // minutes it backfills Paystack payments from the last 48 hours that
  // missed webhook fulfilment (nightly 02:00 Lagos: 30 days), so a paid
  // buyer is enrolled and emailed access without waiting for a manual
  // check. The scheduler itself no-ops without DATABASE_URL/CRON_SECRET.
  const startAccessScheduler = () => {
    if (stopping || app.exitCode !== null || app.signalCode !== null) return;
    accessScheduler = spawn(process.execPath, [join(root, "scripts/access-safety-scheduler.mjs")], {
      cwd: root,
      env: process.env,
      stdio: "inherit",
    });
    const scheduleAccessRestart = () => {
      if (stopping || accessRestartScheduled || app.exitCode !== null || app.signalCode !== null) return;
      accessRestartScheduled = true;
      console.error("[digitalskillx] Access safety scheduler stopped; restarting it in 10 seconds");
      setTimeout(() => {
        accessRestartScheduled = false;
        startAccessScheduler();
      }, 10_000).unref();
    };
    accessScheduler.on("error", (err) => {
      console.error("[digitalskillx] Could not start access safety scheduler:", err.message);
      scheduleAccessRestart();
    });
    accessScheduler.on("exit", (code) => {
      if (!stopping && app.exitCode === null && app.signalCode === null) {
        console.error("[digitalskillx] Access safety scheduler exited with code " + (code ?? "unknown"));
        scheduleAccessRestart();
      }
    });
  };

  if (process.env.NODE_ENV === "production") startAccessScheduler();

  const finish = (code, signal) => {
    stopping = true;
    if (signal) {
      const signalNumber = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }[signal] ?? 1;
      process.exit(128 + signalNumber);
    } else {
      process.exit(code ?? 1);
    }
  };

  app.on("exit", (code, signal) => {
    stopChild(purchaseScheduler);
    stopChild(funnelScheduler);
    stopChild(accessScheduler);
    if (scheduler && scheduler.exitCode === null && scheduler.signalCode === null) {
      stopChild(scheduler);
      scheduler.once("exit", () => finish(code, signal));
      setTimeout(() => finish(code, signal), 5_000).unref();
      return;
    }
    finish(code, signal);
  });

  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(signal, () => {
      stopping = true;
      stopChild(scheduler, signal);
      stopChild(purchaseScheduler, signal);
      stopChild(funnelScheduler, signal);
      stopChild(accessScheduler, signal);
      stopChild(app, signal);
    });
  }
}

main().catch((err) => {
  console.error("[digitalskillx] Startup failed:", err);
  process.exit(1);
});
