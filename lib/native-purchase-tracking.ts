import "server-only";
import {
  PAYSTACK_EXTERNAL_PRODUCTS,
  configuredExternalCourseId,
  readExternalPaystackData,
  type PaystackExternalProduct,
} from "@/lib/paystack-external-products";
import { trackExternalPurchase } from "@/lib/purchase-tracking";
import { bachsExternalProductForCourse } from "@/lib/payments/bachs-external-products";
import { secureLog } from "@/lib/secure-log";
import type { createAdminClientAsync } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";

type Admin = Awaited<ReturnType<typeof createAdminClientAsync>>;

/** Catalog product whose configured course matches, or null for non-catalog courses. */
export function catalogProductForCourse(courseId: string): PaystackExternalProduct | null {
  return (
    PAYSTACK_EXTERNAL_PRODUCTS.find(
      (product) => configuredExternalCourseId(product) === courseId,
    ) ?? null
  );
}

/**
 * Meta Conversions API Purchase for a purchase that was fulfilled through the
 * native DigitalSkillX checkout (guest checkout / payments confirm), which the
 * external Payment Page fulfilment never sees.
 *
 * Fires once per transaction reference, only for a verified successful
 * transaction whose course is in the external product catalog (the AI Ads
 * Automation Masterclass and Build Software With AI) and whose recorded
 * amount matches the catalog price exactly. The send is recorded in
 * paystack_data.purchase_tracking_sent_at only when Meta accepted the event;
 * Meta also dedupes on the shared event_id, so a marker lost to a later
 * webhook payload overwrite can never double-count. Fail-open: never throws.
 */
export async function trackNativeCoursePurchase(args: {
  admin: Admin;
  reference: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  clientIpAddress?: string | null;
  clientUserAgent?: string | null;
}): Promise<void> {
  const { admin, reference } = args;
  try {
    const { data: tx } = await admin
      .from("transactions")
      .select("status, course_id, amount, currency, provider, student_id, paystack_data, provider_data")
      .eq("reference", reference)
      .maybeSingle();
    if (!tx || tx.status !== "success" || !tx.course_id) return;

    const isBachs = tx.provider === "bachs";
    const rawData = isBachs ? tx.provider_data : tx.paystack_data;
    const raw =
      rawData && typeof rawData === "object" && !Array.isArray(rawData)
        ? (rawData as Record<string, unknown>)
        : {};
    const externalMeta = isBachs ? null : readExternalPaystackData(tx.paystack_data);
    if (externalMeta?.purchase_tracking_sent_at || typeof raw.purchase_tracking_sent_at === "string") {
      return;
    }

    // Bachs (USD) purchases track against the international catalog at
    // the exact recorded USD amount; Paystack (NGN) against the NGN
    // catalog. The two never cross: a Bachs row can never fire an NGN
    // value and vice versa.
    let trackingProduct;
    if (isBachs) {
      const bachsProduct = bachsExternalProductForCourse(tx.course_id);
      if (!bachsProduct) return;
      if (tx.currency !== "USD" || tx.amount !== bachsProduct.expectedAmountMinor) {
        secureLog("warn", "purchase-tracking", "native_bachs_amount_mismatch", {
          reference,
          productKey: bachsProduct.key,
        });
        return;
      }
      trackingProduct = {
        key: bachsProduct.key,
        title: bachsProduct.title,
        expectedAmountNgn: 0,
        valueMajor: bachsProduct.expectedAmountMinor / 100,
        currency: "USD",
        metaPixelId: bachsProduct.metaPixelId,
        successRedirectUrl: bachsProduct.successUrl,
      };
    } else {
      const product = catalogProductForCourse(tx.course_id);
      if (!product) return;
      if (tx.amount !== product.expectedAmountKobo) {
        secureLog("warn", "purchase-tracking", "native_amount_mismatch", {
          reference,
          productKey: product.key,
        });
        return;
      }
      trackingProduct = product;
    }

    let email = args.customerEmail?.trim().toLowerCase() || "";
    if (!email && tx.student_id) {
      const { data: profile } = await admin
        .from("profiles")
        .select("email")
        .eq("id", tx.student_id)
        .maybeSingle();
      email = profile?.email?.trim().toLowerCase() || "";
    }
    if (!email) {
      secureLog("warn", "purchase-tracking", "native_skipped", {
        reference,
        reason: "buyer email unavailable",
      });
      return;
    }

    const storedCustomer =
      raw.customer && typeof raw.customer === "object"
        ? (raw.customer as { phone?: string })
        : null;
    const phone = args.customerPhone?.trim() || storedCustomer?.phone?.trim() || null;

    const tracking = await trackExternalPurchase({
      reference,
      customerEmail: email,
      customerPhone: phone,
      assumeNigerianPhone: !isBachs,
      clientIpAddress: args.clientIpAddress ?? null,
      clientUserAgent: args.clientUserAgent ?? null,
      product: trackingProduct,
    });

    if (tracking.meta === "sent") {
      const column = isBachs ? "provider_data" : "paystack_data";
      const { data: fresh } = await admin
        .from("transactions")
        .select(column)
        .eq("reference", reference)
        .maybeSingle();
      const freshValue = (fresh as Record<string, unknown> | null)?.[column];
      const freshRaw =
        freshValue && typeof freshValue === "object" && !Array.isArray(freshValue)
          ? (freshValue as Record<string, unknown>)
          : {};
      await admin
        .from("transactions")
        .update({
          [column]: {
            ...freshRaw,
            purchase_tracking_sent_at: new Date().toISOString(),
          } as unknown as Json,
        })
        .eq("reference", reference);
    }
  } catch (err) {
    secureLog("warn", "purchase-tracking", "native_tracking_failed", {
      reference,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
