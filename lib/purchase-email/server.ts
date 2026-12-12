import "server-only";
import type { DbClient } from "@/lib/db/client";
import type { Json } from "@/types/database";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { getEmailSenderConfig, getPlatformSettingsAdmin } from "@/lib/platform-settings";
import { paymentReceiptEmail, paystackCourseAccessReadyEmail } from "@/lib/email/system-templates";
import { studentFirstName } from "@/lib/student-name";
import { siteUrl } from "@/lib/org";
import { logAudit } from "@/lib/audit";
import { runtimeEnv } from "@/lib/runtime-env";
import { verifyForRecovery } from "@/lib/payment-recovery/server";
import { completePaidCheckout } from "@/lib/guest-checkout";
import { fulfillPaystackExternalCharge } from "@/lib/paystack-external-fulfillment";
import { refulfillPaystackExternalByReference } from "@/lib/paystack-external-refulfill";
import {
  fulfilBachsCheckoutById,
  refulfilBachsExternalByReference,
  verifyBachsSession,
} from "@/lib/payments/bachs-external-server";
import { buildSendPathDeps } from "./send-path";
import { getEmailTelegramUrl } from "@/lib/telegram-visibility-server";
import {
  isExternalPurchase,
  recoverPurchaseAccessWithNewEmail as recoverPurchaseAccessWithNewEmailEngine,
  resendPurchaseAccessEmail as resendPurchaseAccessEmailEngine,
  type Db,
  type PurchaseEmailDeps,
  type RenderedEmail,
  type TxRow,
} from "./engine";

/**
 * Full production deps for the purchase email monitor: worker, reconciliation
 * and the guarded manual resend. Renderers reuse the exact templates the
 * original send path uses. Monitor-driven resends always use the
 * account-setup variant of the access email (login link + forgot-password):
 * no password is stored anywhere, so none can ever be re-emailed.
 */

function asDb(admin: DbClient): Db {
  return admin as unknown as Db;
}

async function loadProfileAndCourse(admin: DbClient, tx: TxRow) {
  if (!tx.student_id || !tx.course_id) return null;
  const [{ data: profile }, { data: course }] = await Promise.all([
    admin.from("profiles").select("full_name, email").eq("id", tx.student_id).maybeSingle(),
    admin.from("courses").select("title, is_coming_soon").eq("id", tx.course_id).maybeSingle(),
  ]);
  if (!profile?.email || !course?.title) return null;
  return { profile, course };
}

async function renderAccessEmail(admin: DbClient, tx: TxRow): Promise<RenderedEmail | null> {
  const loaded = await loadProfileAndCourse(admin, tx);
  if (!loaded) return null;
  const { profile, course } = loaded;
  const settings = await getPlatformSettingsAdmin();
  const sender = await getEmailSenderConfig();
  const base = siteUrl();
  const coursePath = `/courses/${tx.course_id}`;
  const telegramUrl = await getEmailTelegramUrl(tx.course_id).catch(() => null);
  const tpl = paystackCourseAccessReadyEmail({
    telegramUrl,
    earlyAccess: Boolean(course.is_coming_soon),
    firstName: studentFirstName(profile.full_name ?? "there"),
    courseTitle: course.title,
    courseUrl: `${base}${coursePath}`,
    loginUrl: `${base}/login?next=${encodeURIComponent(coursePath)}`,
    // Account-setup variant: the buyer sets their own password via
    // forgot-password. Used for every monitor-driven (re)send.
    isNewAccount: true,
    email: profile.email,
    supportEmail: sender.replyTo ?? sender.fromAddress,
    brandColor: settings.primary_color,
  });
  return { to: String(profile.email).trim().toLowerCase(), subject: tpl.subject, html: tpl.html };
}

async function renderReceiptEmail(admin: DbClient, tx: TxRow): Promise<RenderedEmail | null> {
  const loaded = await loadProfileAndCourse(admin, tx);
  if (!loaded) return null;
  const { profile, course } = loaded;
  const settings = await getPlatformSettingsAdmin();
  const sender = await getEmailSenderConfig();
  const base = siteUrl();
  const tpl = paymentReceiptEmail({
    firstName: studentFirstName(profile.full_name ?? "there"),
    courseTitle: course.title,
    amountMinor: tx.amount,
    currency: tx.currency,
    reference: tx.reference,
    paidAt: tx.created_at,
    courseUrl: `${base}/courses/${tx.course_id}`,
    supportEmail: sender.replyTo ?? sender.fromAddress,
    brandColor: settings.primary_color,
  });
  return { to: String(profile.email).trim().toLowerCase(), subject: tpl.subject, html: tpl.html };
}

/** Full-access Resend key (webhook management key), falling back to the sending key. Never logged. */
function resolveResendReadKey(): string | null {
  const webhook = (runtimeEnv("RESEND_WEBHOOK_API_KEY") ?? process.env.RESEND_WEBHOOK_API_KEY ?? "").trim();
  if (webhook) return webhook;
  const sending = (runtimeEnv("RESEND_API_KEY") ?? process.env.RESEND_API_KEY ?? "").trim();
  return sending || null;
}

async function getResendEmailStatus(messageId: string) {
  const key = resolveResendReadKey();
  if (!key) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(`https://api.resend.com/emails/${encodeURIComponent(messageId)}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: controller.signal,
      cache: "no-store",
    });
    if (res.status === 404) return { lastEvent: "not_found" };
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as { last_event?: string } | null;
    if (!json?.last_event) return null;
    return { lastEvent: String(json.last_event) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function buildPurchaseEmailDeps(admin?: DbClient): Promise<{ db: Db; deps: PurchaseEmailDeps; admin: DbClient }> {
  const client = admin ?? (await createAdminClientAsync());
  const db = asDb(client);
  const base = buildSendPathDeps();
  const deps: PurchaseEmailDeps = {
    ...base,
    renderAccessEmail: (tx) => renderAccessEmail(client, tx),
    renderReceiptEmail: (tx) => renderReceiptEmail(client, tx),
    verifyPaystack: async (reference) => {
      // Provider-aware despite the historical name: Bachs purchases are
      // verified against the Bachs checkout session, never Paystack.
      const { data: txRow } = await client
        .from("transactions")
        .select("provider, provider_data")
        .eq("reference", reference)
        .maybeSingle();
      if (txRow?.provider === "bachs") {
        const checkoutId =
          txRow.provider_data &&
          typeof txRow.provider_data === "object" &&
          !Array.isArray(txRow.provider_data) &&
          typeof (txRow.provider_data as Record<string, unknown>).bachs_checkout_id === "string"
            ? ((txRow.provider_data as Record<string, unknown>).bachs_checkout_id as string)
            : reference;
        const session = await verifyBachsSession(checkoutId).catch(() => null);
        if (!session) return null;
        const paid = session.paymentStatus === "succeeded" || session.status === "completed";
        return {
          status: paid ? "success" : (session.status ?? "pending"),
          amount: session.baseAmountMinor ?? undefined,
          currency: session.baseCurrency ?? undefined,
        };
      }
      const outcome = await verifyForRecovery(reference, client);
      if (outcome.kind !== "ok") return null;
      return { status: outcome.status, amount: outcome.amount, currency: outcome.currency };
    },
    repairEnrolment: async (tx) => {
      try {
        if (tx.provider === "bachs") {
          const result = await fulfilBachsCheckoutById(tx.reference, client);
          return result.ok ? { ok: true } : { ok: false, error: result.reason };
        }
        if (isExternalPurchase(tx)) {
          const result = await fulfillPaystackExternalCharge({ reference: tx.reference, admin: client });
          if (!result.handled) return { ok: false, error: "external_payment_not_recognised" };
          return result.ok ? { ok: true } : { ok: false, error: result.error };
        }
        const result = await completePaidCheckout(tx.reference);
        return result.ok
          ? { ok: true }
          : { ok: false, error: "error" in result ? String(result.error) : "checkout_completion_failed" };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "enrolment_repair_failed" };
      }
    },
    refulfilHeld: async (tx) => {
      try {
        if (tx.provider === "bachs") {
          return await refulfilBachsExternalByReference(tx.reference, client);
        }
        const result = await refulfillPaystackExternalByReference(tx.reference);
        return result.ok ? { ok: true } : { ok: false, error: result.error ?? "held_refulfil_failed" };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "held_refulfil_failed" };
      }
    },
    getResendEmailStatus,
    updateAccountEmail: async (studentId, newEmail) => {
      // Move the login identity: Supabase auth account first (it owns the
      // email), then the profile mirror. Payment, enrolment and certificate
      // records key off the student id and are never touched.
      const { error: authError } = await client.auth.admin.updateUserById(studentId, {
        email: newEmail,
        email_confirm: true,
      });
      if (authError) {
        const message = authError.message.toLowerCase();
        if (/already|exists|duplicate|registered/.test(message)) return { ok: false, error: "email_in_use" as const };
        console.error("[purchase-email] recovery auth email update failed:", authError.message);
        return { ok: false, error: "account_update_failed" as const };
      }
      const { error: profileError } = await client
        .from("profiles")
        .update({ email: newEmail })
        .eq("id", studentId);
      if (profileError) {
        console.error("[purchase-email] recovery profile email update failed:", profileError.message);
        return { ok: false, error: "account_update_failed" as const };
      }
      return { ok: true as const };
    },
    audit: async (entry) => {
      await logAudit({
        action: entry.action,
        targetType: "purchase_email_delivery",
        targetId: entry.targetId ?? null,
        metadata: (entry.metadata ?? {}) as Json,
      });
    },
  };
  return { db, deps, admin: client };
}

/**
 * Guarded manual resend of a purchase access email (admin action and the
 * later recovery script share this exact function). Verifies the payment with
 * Paystack, confirms the enrolment, checks delivery history, refuses
 * delivered/suppressed recipients, sends the account-setup variant through
 * the tracked path, and audits the outcome.
 */
export async function resendPurchaseAccessEmail(
  transactionReference: string,
  opts: { actor: string },
) {
  const { db, deps } = await buildPurchaseEmailDeps();
  return resendPurchaseAccessEmailEngine(db, deps, transactionReference, opts);
}

/**
 * Alternative-email account recovery (admin action). Support verifies the
 * buyer's payment and identity through a private channel; this moves the
 * login email and sends a fresh account-setup access email to the new
 * address through the tracked path. All guards live in the engine.
 */
export async function recoverPurchaseAccessEmail(
  transactionReference: string,
  opts: { newEmail: string; actor: string; paymentVerified: boolean; identityVerified: boolean },
) {
  const { db, deps } = await buildPurchaseEmailDeps();
  return recoverPurchaseAccessWithNewEmailEngine(db, deps, transactionReference, opts);
}
