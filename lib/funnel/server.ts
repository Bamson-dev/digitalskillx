import "server-only";
import type { DbClient } from "@/lib/db/client";
import { sanitizeProducts } from "@/lib/funnel/fallback";
import { realPriceFor } from "@/lib/real-prices";
import { isMissingRelationError } from "@/lib/schema-guard";
import { nairaToKobo } from "@/lib/currency";
import { siteUrl } from "@/lib/org";
import {
  generateReference,
  initializeTransaction,
  paystackConfigured,
  verifyTransaction,
  chargeAuthorization,
} from "@/lib/paystack";
import { CHECKOUT_REF_COOKIE, checkoutRefCookieOptions, hashCheckoutBinding } from "@/lib/checkout-binding";
import { isGenericImportModuleTitle, isUnusableLessonTitle } from "@/lib/lesson-display";
import { captureCheckoutAttempt } from "@/lib/payment-recovery/hooks";
import {
  autoMapForProduct,
  bundlePriceForProducts,
  emailGapOk,
  isLaunchLive,
  launchEndsAt,
  lessonTopicTag,
  oneClickAllowed,
  orderStoreProducts,
  productKey,
  quotePrice,
  resolveOfferTarget,
  buildFunnelEmailCopy,
  type FunnelProduct,
  type FunnelProductType,
  type FunnelSlot,
  type FunnelSurface,
  type OfferMapEntry,
  type PriceQuote,
} from "@/lib/funnel/core";
import {
  lagosDayKey,
  lagosDayStart,
  promoCapForToday,
  welcomeHiddenUntil,
  welcomeStep,
  PROMO_BASE_DAILY_CAP,
} from "@/lib/grow/core";
import { runtimeEnv } from "@/lib/runtime-env";
import { captureSavedAuthorizationWithDeps } from "@/lib/funnel/saved-authorization";
import { secureLog } from "@/lib/secure-log";
import { isStagingServer, STAGING_PAYMENTS_OFF_MESSAGE } from "@/lib/staging-guard-server";
import { createBachsCheckoutSession } from "@/lib/payments/bachs";
import { bachsConfigured } from "@/lib/env-bachs";
import { usdQuote } from "@/lib/usd-pricing";

export type FunnelSettings = {
  oneClickEnabled: boolean;
  installedAt: string | null;
  tablesReady: boolean;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function missingTable(error: { message?: string } | null | undefined): boolean {
  return Boolean(error?.message && isMissingRelationError(error.message));
}

export async function getFunnelSettings(admin: DbClient): Promise<FunnelSettings> {
  const { data, error } = await admin
    .from("funnel_settings")
    .select("one_click_enabled, installed_at")
    .eq("id", "default")
    .maybeSingle();
  if (error) {
    if (missingTable(error)) return { oneClickEnabled: false, installedAt: null, tablesReady: false };
    throw new Error(error.message);
  }
  return {
    oneClickEnabled: Boolean(data?.one_click_enabled),
    installedAt: data?.installed_at ?? null,
    tablesReady: true,
  };
}

/**
 * One-click may only be switched ON after a Paystack test-mode charge
 * has passed. That proof is recorded by setting
 * FUNNEL_ONE_CLICK_TEST_MODE_PASSED=true in the server environment;
 * unset (the default) means not passed and one-click stays OFF.
 * Turning one-click OFF is always allowed.
 */
export function oneClickTestModePassed(): boolean {
  return runtimeEnv("FUNNEL_ONE_CLICK_TEST_MODE_PASSED") === "true";
}

export async function setOneClickEnabled(admin: DbClient, enabled: boolean) {
  if (enabled && !oneClickTestModePassed()) {
    throw new Error(
      "One-click cannot be switched ON until a Paystack test-mode charge has passed " +
        "(set FUNNEL_ONE_CLICK_TEST_MODE_PASSED=true in the server environment after the test).",
    );
  }
  const { error } = await admin
    .from("funnel_settings")
    .upsert(
      { id: "default", one_click_enabled: enabled, updated_at: new Date().toISOString() },
      { onConflict: "id" },
    );
  if (error) throw new Error(error.message);
}

/**
 * Saved-authorization counts for the admin panel. Counts only: the
 * authorization codes themselves never leave the server.
 */
export async function countSavedAuthorizations(
  admin: DbClient,
): Promise<{ reusable: number; total: number } | null> {
  const [reusable, total] = await Promise.all([
    admin
      .from("funnel_saved_authorizations")
      .select("student_id", { count: "exact", head: true })
      .eq("reusable", true),
    admin
      .from("funnel_saved_authorizations")
      .select("student_id", { count: "exact", head: true }),
  ]);
  if (reusable.error || total.error) {
    console.error(
      "[funnel] saved authorization count failed",
      reusable.error?.message ?? total.error?.message,
    );
    return null;
  }
  return { reusable: reusable.count ?? 0, total: total.count ?? 0 };
}

// ── Welcome card dismissal (server-side, replaces localStorage) ─────

export async function isWelcomeCardHidden(
  admin: DbClient,
  studentId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const { data, error } = await admin
    .from("funnel_welcome_dismissals")
    .select("hide_until")
    .eq("student_id", studentId)
    .maybeSingle();
  if (error) {
    // Pre-migration or a read hiccup must not crash the dashboard;
    // the new-student age gate still applies.
    console.error("[funnel] welcome dismissal lookup failed", error.message);
    return false;
  }
  return Boolean(data?.hide_until && new Date(data.hide_until).getTime() > now.getTime());
}

export async function dismissWelcomeCard(
  admin: DbClient,
  studentId: string,
  now: Date = new Date(),
): Promise<string> {
  const hideUntil = welcomeHiddenUntil(now);
  const { error } = await admin.from("funnel_welcome_dismissals").upsert(
    { student_id: studentId, hide_until: hideUntil, updated_at: now.toISOString() },
    { onConflict: "student_id" },
  );
  if (error) throw new Error(error.message);
  return hideUntil;
}

// ── Catalog ──────────────────────────────────────────────────────────

/**
 * Every paid product that can be offered: published paid courses plus
 * active paid digital products. Free products are never funnel offers.
 * Contents come from real module and lesson titles.
 */
export async function loadFunnelCatalog(
  admin: DbClient,
  opts: { includeZeroPrice?: boolean } = {},
): Promise<FunnelProduct[]> {
  // includeZeroPrice is for the admin listings audit only. Offers,
  // store and checkout always use the paid-only catalog.
  const courseQuery = admin
    .from("courses")
    .select(
      "id, title, description, short_description, thumbnail_url, price_ngn, price_usd, created_at, tags, learning_outcomes, category:course_categories(name), modules(id, title, position, lessons(id, title, position, duration_seconds))",
    )
    .eq("visibility", "published");
  const digitalQuery = admin
    .from("digital_products")
    .select("id, title, description, price_ngn, price_usd, created_at, is_active")
    .eq("is_active", true);
  const [{ data: courses, error: courseError }, { data: digitals }, { data: launches }] =
    await Promise.all([
      (opts.includeZeroPrice ? courseQuery : courseQuery.gt("price_ngn", 0))
        .order("created_at", { ascending: false })
        .limit(200),
      (opts.includeZeroPrice ? digitalQuery : digitalQuery.gt("price_ngn", 0)).limit(200),
      admin.from("funnel_product_launches").select("product_type, product_id, launched_at"),
    ]);
  if (courseError) throw new Error(courseError.message);
  const launchMap = new Map<string, string>(
    ((launches ?? []) as Array<Record<string, string>>).map((l) => [
      `${l.product_type}:${l.product_id}`,
      l.launched_at,
    ]),
  );

  const products: FunnelProduct[] = [];
  for (const c of (courses ?? []) as Array<Record<string, any>>) {
    const modules = [...((c.modules as Array<Record<string, any>>) ?? [])].sort(
      (a, b) => (a.position ?? 0) - (b.position ?? 0),
    );
    const contents: string[] = [];
    let lessonCount = 0;
    let genericLessonTitles = 0;
    let lessonsMissingLength = 0;
    for (const m of modules) {
      if (m.title && !isGenericImportModuleTitle(String(m.title))) {
        contents.push(String(m.title));
      }
      const lessons = [...((m.lessons as Array<Record<string, any>>) ?? [])].sort(
        (a, b) => (a.position ?? 0) - (b.position ?? 0),
      );
      lessonCount += lessons.length;
      for (const l of lessons) {
        if (isUnusableLessonTitle(l.title ? String(l.title) : null)) genericLessonTitles += 1;
        if (!Number(l.duration_seconds)) lessonsMissingLength += 1;
      }
      for (const l of lessons.slice(0, 3)) {
        if (l.title && !isUnusableLessonTitle(String(l.title))) contents.push(String(l.title));
      }
    }
    const real = realPriceFor({ id: c.id, title: String(c.title ?? "") });
    products.push({
      type: "course",
      id: c.id,
      title: c.title,
      description: c.description ?? "",
      shortDescription: c.short_description ?? "",
      imageUrl: c.thumbnail_url ?? null,
      publicPriceNgn: real?.publicPriceNgn ?? (Number(c.price_ngn) || 0),
      fixedPriceNgn: real?.fixedPriceNgn,
      worthNgn: real?.worthNgn,
      createdAt: c.created_at ?? null,
      categoryName: c.category?.name ?? null,
      tags: Array.isArray(c.tags) ? c.tags.map(String) : [],
      learningOutcomes: Array.isArray(c.learning_outcomes)
        ? c.learning_outcomes.map(String)
        : [],
      contents: contents.slice(0, 14),
      launchedAt: launchMap.get(`course:${c.id}`) ?? null,
      lessonCount,
      moduleCount: modules.length,
      genericLessonTitles,
      lessonsMissingLength,
      priceUsd: Number(c.price_usd) || 0,
    });
  }
  for (const d of (digitals ?? []) as Array<Record<string, any>>) {
    const realD = realPriceFor({ id: d.id, title: String(d.title ?? "") });
    products.push({
      type: "digital_product",
      id: d.id,
      title: d.title,
      description: d.description ?? "",
      shortDescription: "",
      imageUrl: null,
      publicPriceNgn: realD?.publicPriceNgn ?? (Number(d.price_ngn) || 0),
      fixedPriceNgn: realD?.fixedPriceNgn,
      worthNgn: realD?.worthNgn,
      createdAt: d.created_at ?? null,
      categoryName: null,
      tags: [],
      learningOutcomes: [],
      contents: [],
      launchedAt: launchMap.get(`digital_product:${d.id}`) ?? null,
      priceUsd: Number(d.price_usd) || 0,
    });
  }
  return sanitizeProducts(products, "catalog", { allowZeroPrice: opts.includeZeroPrice });
}

export function findProduct(
  catalog: FunnelProduct[],
  type: FunnelProductType,
  id: string,
): FunnelProduct | null {
  return catalog.find((p) => p.type === type && p.id === id) ?? null;
}

// ── Ownership + student status ───────────────────────────────────────

export async function loadOwnedKeys(
  admin: DbClient,
  studentId: string | null,
): Promise<Set<string>> {
  if (!studentId) return new Set();
  const [{ data: enrollments }, { data: entitlements }] = await Promise.all([
    admin.from("enrollments").select("course_id").eq("student_id", studentId).limit(2000),
    admin
      .from("digital_product_entitlements")
      .select("digital_product_id")
      .eq("student_id", studentId)
      .limit(2000),
  ]);
  const owned = new Set<string>();
  for (const r of enrollments ?? []) owned.add(`course:${r.course_id}`);
  for (const r of entitlements ?? []) owned.add(`digital_product:${r.digital_product_id}`);
  return owned;
}

/**
 * Student = at least one paid purchase. A successful paid transaction is
 * proof; enrolment in a paid course also counts, because some buyers paid
 * through external pages (Nestuge, Paystack payment pages) and were
 * enrolled from that payment.
 */
export async function isPaidStudent(
  admin: DbClient,
  studentId: string | null,
  catalog?: FunnelProduct[],
): Promise<boolean> {
  if (!studentId) return false;
  const { data: tx } = await admin
    .from("transactions")
    .select("id")
    .eq("student_id", studentId)
    .eq("status", "success")
    .gt("amount", 0)
    .limit(1)
    .maybeSingle();
  if (tx) return true;
  const { data: enrollments } = await admin
    .from("enrollments")
    .select("course_id")
    .eq("student_id", studentId)
    .limit(2000);
  const enrolledIds: string[] = [...new Set(((enrollments ?? []) as Array<{course_id:string}>).map((r) => String((r as {course_id:string}).course_id)))];
  if (!enrolledIds.length) return false;
  // Enrolment in any priced course counts, even when that course is not
  // in the published funnel catalog (private-link/backend grants, Draft
  // Profit Kit). Catalog-only matching priced real students as public.
  const { data: priced } = await admin
    .from("courses")
    .select("id")
    .in("id", enrolledIds)
    .gt("price_ngn", 0)
    .limit(1);
  if ((priced ?? []).length) return true;
  const paidCourseIds = new Set((catalog ?? []).filter((p) => p.type === "course").map((p) => p.id));
  return enrolledIds.some((id) => paidCourseIds.has(id));
}

export async function findStudentByEmail(
  admin: DbClient,
  email: string,
): Promise<{ id: string; email: string; full_name: string | null } | null> {
  const { data } = await admin
    .from("profiles")
    .select("id, email, full_name")
    .ilike("email", email.trim().toLowerCase())
    .maybeSingle();
  return data ?? null;
}

// ── Offer map ────────────────────────────────────────────────────────

export async function loadOfferMap(admin: DbClient): Promise<OfferMapEntry[]> {
  const { data, error } = await admin
    .from("funnel_offer_map")
    .select("source_type, source_id, slot, topic_tag, target_type, target_id, is_auto, is_active")
    .limit(2000);
  if (error) {
    if (missingTable(error)) return [];
    throw new Error(error.message);
  }
  return ((data ?? []) as Array<Record<string, any>>).map((r) => ({
    sourceType: r.source_type,
    sourceId: r.source_id,
    slot: r.slot,
    topicTag: r.topic_tag ?? "",
    targetType: r.target_type,
    targetId: r.target_id,
    isAuto: Boolean(r.is_auto),
    isActive: r.is_active !== false,
  }));
}

/**
 * Auto-fill the map for every paid product that has no row for a slot,
 * and start a launch window for paid products first created after the
 * funnel was installed. Admin edits (is_auto = false) are never touched.
 * Safe to call on every admin/store load; inserts only what is missing.
 */
export async function ensureFunnelSetup(
  admin: DbClient,
  catalog: FunnelProduct[],
): Promise<{ map: OfferMapEntry[]; catalog: FunnelProduct[] }> {
  const settings = await getFunnelSettings(admin);
  if (!settings.tablesReady) return { map: [], catalog };

  // New paid products get a launch window from first sighting after
  // install. Products that existed before install never do.
  if (settings.installedAt) {
    const installedMs = new Date(settings.installedAt).getTime();
    const fresh = catalog.filter(
      (p) =>
        !p.launchedAt &&
        p.createdAt &&
        new Date(p.createdAt).getTime() > installedMs,
    );
    for (const p of fresh) {
      const launchedAt = new Date().toISOString();
      const { error } = await admin
        .from("funnel_product_launches")
        .insert({ product_type: p.type, product_id: p.id, launched_at: launchedAt });
      if (!error) p.launchedAt = launchedAt;
    }
  }

  let map = await loadOfferMap(admin);
  const have = new Set(map.map((m) => `${m.sourceType}:${m.sourceId}:${m.slot}:${m.topicTag}`));
  const inserts: Array<Record<string, unknown>> = [];
  for (const source of catalog) {
    for (const entry of autoMapForProduct(source, catalog)) {
      const key = `${entry.sourceType}:${entry.sourceId}:${entry.slot}:${entry.topicTag}`;
      if (have.has(key)) continue;
      have.add(key);
      inserts.push({
        source_type: entry.sourceType,
        source_id: entry.sourceId,
        slot: entry.slot,
        topic_tag: entry.topicTag,
        target_type: entry.targetType,
        target_id: entry.targetId,
        is_auto: true,
        is_active: true,
      });
    }
  }
  if (inserts.length) {
    const { error } = await admin.from("funnel_offer_map").insert(inserts);
    if (!error) map = await loadOfferMap(admin);
  }
  return { map, catalog };
}

export async function saveOfferMapEntry(
  admin: DbClient,
  entry: OfferMapEntry,
): Promise<void> {
  const { error } = await admin.from("funnel_offer_map").upsert(
    {
      source_type: entry.sourceType,
      source_id: entry.sourceId,
      slot: entry.slot,
      topic_tag: entry.topicTag,
      target_type: entry.targetType,
      target_id: entry.targetId,
      is_auto: false,
      is_active: entry.isActive,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "source_type,source_id,slot,topic_tag" },
  );
  if (error) throw new Error(error.message);
}

export type ResolvedOffer = {
  product: FunnelProduct;
  quote: PriceQuote;
  slot: FunnelSlot;
};

/** Mapped target if unowned, else next best unowned. Null when nothing to offer. */
export function resolveOffer(args: {
  source: FunnelProduct;
  slot: FunnelSlot;
  catalog: FunnelProduct[];
  map: OfferMapEntry[];
  ownedKeys: Set<string>;
  isStudent: boolean;
  topicTag?: string;
  excludeKeys?: Set<string>;
  now?: Date;
}): ResolvedOffer | null {
  const rows = args.map.filter(
    (m) =>
      m.sourceType === args.source.type &&
      m.sourceId === args.source.id &&
      m.slot === args.slot &&
      m.isActive,
  );
  const row =
    (args.topicTag ? rows.find((m) => m.topicTag === args.topicTag) : undefined) ??
    rows.find((m) => m.topicTag === "");
  const target = resolveOfferTarget({
    source: args.source,
    slot: args.slot,
    catalog: args.catalog,
    ownedKeys: args.ownedKeys,
    mappedTargetKey: row ? `${row.targetType}:${row.targetId}` : null,
    excludeKeys: args.excludeKeys,
  });
  if (!target) return null;
  return {
    product: target,
    quote: quotePrice(target, { isStudent: args.isStudent, now: args.now }),
    slot: args.slot,
  };
}

// ── Events ───────────────────────────────────────────────────────────

export async function recordFunnelEvent(
  admin: DbClient,
  event: {
    studentId?: string | null;
    email?: string | null;
    eventType: "shown" | "clicked" | "declined" | "dismissed" | "purchased";
    surface: FunnelSurface;
    source?: { type: FunnelProductType; id: string } | null;
    target?: { type: FunnelProductType; id: string; title?: string } | null;
    amountNgn?: number;
    reference?: string | null;
  },
): Promise<void> {
  try {
    await admin.from("funnel_events").insert({
      student_id: event.studentId ?? null,
      email: event.email ?? null,
      event_type: event.eventType,
      surface: event.surface,
      source_type: event.source?.type ?? null,
      source_id: event.source?.id ?? null,
      target_type: event.target?.type ?? null,
      target_id: event.target?.id ?? null,
      target_title: event.target?.title ?? null,
      amount_ngn: Math.max(0, Math.round(event.amountNgn ?? 0)),
      reference: event.reference ?? null,
    });
  } catch {
    // Analytics must never break checkout or a page.
  }
}

// ── Checkout ─────────────────────────────────────────────────────────

export type FunnelCheckoutItem = {
  product: FunnelProduct;
  surface: FunnelSurface;
  priceNgn: number;
};

/**
 * One Paystack payment for one or more funnel items (main + bump,
 * complete-collection bundle, upsell, downsell). Prices are resolved on
 * the server. Fulfilment runs through the existing commerce path: the
 * meta carries every course and digital product in the payment.
 * Prefilled checkout (email and name) with card, bank transfer and USSD.
 */
export async function initializeFunnelCheckout(args: {
  admin: DbClient;
  studentId: string | null;
  email: string;
  fullName: string;
  phone?: string | null;
  items: FunnelCheckoutItem[];
  source?: { type: FunnelProductType; id: string } | null;
  callbackPath: string;
  currency?: "NGN"|"USD";
  isStudent?: boolean;
}): Promise<{ authorizationUrl: string; reference: string; totalNgn: number; totalUsd?: number }> {
  const { admin } = args;
  const usd = args.currency === "USD";
  if (usd ? !(await bachsConfigured()) : isStagingServer() || !(await paystackConfigured())) {
    throw new Error(usd ? "Dollar payment is not available right now. You can pay in Naira instead." : STAGING_PAYMENTS_OFF_MESSAGE);
  }
  const totalNgn = args.items.reduce((s, i) => s + i.priceNgn, 0);
  const usdPrices = args.items.map(i=>usdQuote(i.product, Boolean(args.isStudent)));
  if (usd && usdPrices.some(v=>v==null)) throw new Error("This product is not available in dollars yet.");
  const totalUsd = usdPrices.reduce((s:number,v)=>s+(v??0),0);
  if (totalNgn <= 0 || !args.items.length) throw new Error("Nothing to pay for.");
  const reference = generateReference();
  const courseIds = args.items.filter((i) => i.product.type === "course").map((i) => i.product.id);
  const digitalIds = args.items
    .filter((i) => i.product.type === "digital_product")
    .map((i) => i.product.id);
  const primaryCourseId = courseIds[0] ?? null;

  const meta = {
    commerce: {
      kind: "offer" as const,
      course_ids: courseIds,
      digital_product_ids: digitalIds,
    },
    funnel: {
      items: args.items.map((i) => ({
        type: i.product.type,
        id: i.product.id,
        title: i.product.title,
        surface: i.surface,
        amount_ngn: i.priceNgn,
      })),
      source_type: args.source?.type ?? null,
      source_id: args.source?.id ?? null,
    },
    checkout_email: args.email,
    checkout_full_name: args.fullName,
  };

  const { error: txError } = await admin.from("transactions").insert({
    student_id: args.studentId,
    course_id: primaryCourseId,
    digital_product_id: digitalIds[0] ?? null,
    amount: usd ? Math.round(totalUsd*100) : nairaToKobo(totalNgn),
    currency: usd ? "USD" : "NGN",
    reference,
    status: "pending",
    provider: usd ? "bachs" : "paystack",
    // Dual-write: the Paystack webhook replaces paystack_data with the
    // event payload, provider_data survives and fulfilment reads it.
    provider_data: meta,
    paystack_data: meta,
  });
  if (txError) throw new Error(txError.message);

  await captureCheckoutAttempt(admin, {
    reference,
    email: args.email,
    fullName: args.fullName,
    phone: args.phone ?? null,
    studentId: args.studentId,
    courseId: primaryCourseId,
    productTitle: args.items.map((i) => i.product.title).join(" + ").slice(0, 200),
    amountKobo: nairaToKobo(totalNgn),
  }).catch(() => {});

  try {
    if (usd) {
      const session = await createBachsCheckoutSession({reference,customerName:args.fullName,customerEmail:args.email,amountMinor:Math.round(totalUsd*100),currency:"USD",courseTitle:args.items.map(i=>i.product.title).join(" + "),successUrl:`${siteUrl()}${args.callbackPath}?reference=${reference}`,cancelUrl:`${siteUrl()}/store`});
      await admin.from("transactions").update({provider_data:{...meta,bachs_checkout_id:session.id}}).eq("reference",reference);
      return {authorizationUrl:session.url,reference,totalNgn,totalUsd};
    }
    const init = await initializeTransaction({
      email: args.email,
      amountMinor: nairaToKobo(totalNgn),
      currency: "NGN",
      reference,
      callbackUrl: `${siteUrl()}${args.callbackPath}`,
      metadata: {
        buyer_email: args.email,
        buyer_full_name: args.fullName,
        currency: "NGN",
        funnel: "student_sales_funnel",
        ...(primaryCourseId ? { course_id: primaryCourseId } : {}),
        ...(args.studentId ? { student_id: args.studentId } : {}),
      },
      customerName: args.fullName,
      channels: ["card", "bank", "ussd", "bank_transfer"],
    });
    return { authorizationUrl: init.authorization_url, reference, totalNgn };
  } catch (err) {
    await admin
      .from("transactions")
      .update({ status: "failed" })
      .eq("reference", reference)
      .eq("status", "pending");
    throw err;
  }
}

export function funnelCheckoutCookie(reference: string, email: string) {
  return {
    name: CHECKOUT_REF_COOKIE,
    value: hashCheckoutBinding(reference, email),
    options: checkoutRefCookieOptions(),
  };
}

// ── Saved authorization (one-click) ──────────────────────────────────

/**
 * Capture the reusable card authorization from a verified payment so a
 * later upsell can offer one-click. Stored server-side only.
 *
 * The payment is re-verified with Paystack here; only a verified
 * successful, reusable card authorization is saved (transfer/USSD and
 * non-reusable authorizations are skipped). The upsert is idempotent on
 * student_id, so webhook retries converge on one row. Every outcome is
 * logged with reference and channel only, never card data or secrets.
 * Capturing never enables one-click charging, which stays default OFF.
 */
export async function captureSavedAuthorization(
  admin: DbClient,
  reference: string,
  studentId: string | null,
  email: string,
): Promise<{ last4: string | null; reusable: boolean }> {
  const result = await captureSavedAuthorizationWithDeps({
    reference,
    studentId,
    email,
    verify: (ref) => verifyTransaction(ref),
    upsert: async (row) => {
      const { error } = await admin
        .from("funnel_saved_authorizations")
        .upsert(row, { onConflict: "student_id" });
      return { error };
    },
    log: (level, outcome, meta) => {
      secureLog(level, "funnel/saved-authorization", outcome, {
        reference: meta.reference,
        channel: meta.channel,
      });
    },
  });
  return { last4: result.last4, reusable: result.reusable };
}

export async function loadSavedAuthorization(
  admin: DbClient,
  studentId: string | null,
): Promise<{ authorizationCode: string; last4: string | null; reusable: boolean } | null> {
  if (!studentId) return null;
  const { data, error } = await admin
    .from("funnel_saved_authorizations")
    .select("authorization_code, last4, reusable")
    .eq("student_id", studentId)
    .maybeSingle();
  if (error || !data) return null;
  return {
    authorizationCode: data.authorization_code,
    last4: data.last4 ?? null,
    reusable: Boolean(data.reusable),
  };
}

/**
 * Charge a saved authorization after an explicit tap. Creates the
 * transaction first, charges, then the caller verifies and fulfils
 * through completePaidCheckout. Never called without the tap.
 */
export async function chargeOneClick(args: {
  admin: DbClient;
  studentId: string;
  email: string;
  fullName: string;
  authorizationCode: string;
  item: FunnelCheckoutItem;
  source?: { type: FunnelProductType; id: string } | null;
}): Promise<{ reference: string }> {
  const { admin } = args;
  const reference = generateReference();
  const courseIds = args.item.product.type === "course" ? [args.item.product.id] : [];
  const digitalIds = args.item.product.type === "digital_product" ? [args.item.product.id] : [];
  const meta = {
    commerce: { kind: "offer" as const, course_ids: courseIds, digital_product_ids: digitalIds },
    funnel: {
      items: [
        {
          type: args.item.product.type,
          id: args.item.product.id,
          title: args.item.product.title,
          surface: args.item.surface,
          amount_ngn: args.item.priceNgn,
        },
      ],
      source_type: args.source?.type ?? null,
      source_id: args.source?.id ?? null,
      one_click: true,
    },
    checkout_email: args.email,
    checkout_full_name: args.fullName,
  };
  const { error: txError } = await admin.from("transactions").insert({
    student_id: args.studentId,
    course_id: courseIds[0] ?? null,
    digital_product_id: digitalIds[0] ?? null,
    amount: nairaToKobo(args.item.priceNgn),
    currency: "NGN",
    reference,
    status: "pending",
    provider: usd ? "bachs" : "paystack",
    provider_data: meta,
    paystack_data: meta,
  });
  if (txError) throw new Error(txError.message);
  try {
    const charged = await chargeAuthorization({
      authorizationCode: args.authorizationCode,
      email: args.email,
      amountMinor: nairaToKobo(args.item.priceNgn),
      reference,
      metadata: {
        buyer_email: args.email,
        buyer_full_name: args.fullName,
        currency: "NGN",
        funnel: "student_sales_funnel",
        student_id: args.studentId,
        ...(courseIds[0] ? { course_id: courseIds[0] } : {}),
      },
    });
    if (charged.status !== "success") {
      await admin.from("transactions").update({ status: "failed" }).eq("reference", reference);
      throw new Error("That card could not be charged. Use the normal checkout instead.");
    }
  } catch (err) {
    await admin
      .from("transactions")
      .update({ status: "failed" })
      .eq("reference", reference)
      .eq("status", "pending");
    throw err;
  }
  return { reference };
}

// ── Store ────────────────────────────────────────────────────────────

export async function loadStore(args: {
  admin: DbClient;
  studentId: string;
}): Promise<{
  products: FunnelProduct[];
  ownedKeys: Set<string>;
  isStudent: boolean;
  bundle: { products: FunnelProduct[]; publicTotalNgn: number; priceNgn: number } | null;
}> {
  const { admin, studentId } = args;
  let catalog = await loadFunnelCatalog(admin);
  const setup = await ensureFunnelSetup(admin, catalog);
  catalog = setup.catalog;
  const [ownedKeys, student] = await Promise.all([
    loadOwnedKeys(admin, studentId),
    isPaidStudent(admin, studentId, catalog),
  ]);
  const bestMatchKeys = new Set<string>();
  for (const row of setup.map) {
    if (ownedKeys.has(`${row.sourceType}:${row.sourceId}`)) {
      bestMatchKeys.add(`${row.targetType}:${row.targetId}`);
    }
  }
  const products = orderStoreProducts({ catalog, ownedKeys, bestMatchKeys });
  // Bundle counts sellable products only; zero-price ("Free") courses
  // are excluded even if one reaches the catalog.
  const unowned = products.filter((p) => !ownedKeys.has(productKey(p)));
  const publicTotal = unowned.reduce((s, p) => s + p.publicPriceNgn, 0);
  return {
    products,
    ownedKeys,
    isStudent: student,
    bundle:
      student && unowned.length >= 2
        ? { products: unowned, publicTotalNgn: publicTotal, priceNgn: bundlePriceForProducts(unowned) }
        : null,
  };
}

// ── Funnel emails ────────────────────────────────────────────────────

type EmailCandidate = {
  studentId: string;
  email: string;
  fullName: string | null;
  trigger: string;
  step: number;
  target: FunnelProduct;
  sourceTitle: string | null;
  context: "post_purchase" | "completion" | "comeback" | "launch" | "launch_reminder";
  dedupeKey: string;
};

export type PromoCapState = {
  dailyCap: number;
  sentToday: number;
  remainingToday: number;
  bounceRate: number | null;
  complaintRate: number | null;
};

const PROMO_SENT_STATUSES = ["sent", "bounced", "complained"];

/**
 * True daily promo cap, enforced across every 6-hourly run.
 *
 * The cap state lives in funnel_settings (promo_daily_cap +
 * promo_cap_day, migration 0077): it advances at most once per Lagos
 * day, by +50%, and only when the last 7 days' bounce rate is under
 * 2% and complaint rate under 0.1%. Otherwise it holds at 300.
 * sentToday counts today's funnel_email_log sends (Lagos day), so
 * four runs in a day share one cap instead of 300 each.
 *
 * Health feed: email_suppressions rows with reason bounce/complaint
 * created in the last 7 days (funnel promo bounces/complaints land
 * there via the Resend webhook; recovery/campaign suppressions count
 * too, which is conservative) over funnel promo sends in the same
 * window. Under 100 sends, or any read error, rates are unknown and
 * the cap holds at 300 rather than ramping on no data. Before
 * migration 0077 the cap columns are missing and this still enforces
 * a flat 300/day from the log count.
 */
export async function resolvePromoDailyCap(
  admin: DbClient,
  now: Date = new Date(),
): Promise<PromoCapState> {
  const todayKey = lagosDayKey(now);
  const dayStart = lagosDayStart(todayKey).toISOString();
  const weekStart = new Date(now.getTime() - 7 * DAY_MS).toISOString();

  const [sentTodayRes, sentWeekRes, suppressionsRes, settingsRes] = await Promise.all([
    admin
      .from("funnel_email_log")
      .select("id", { count: "exact", head: true })
      .in("status", PROMO_SENT_STATUSES)
      .gte("created_at", dayStart),
    admin
      .from("funnel_email_log")
      .select("id", { count: "exact", head: true })
      .in("status", PROMO_SENT_STATUSES)
      .gte("created_at", weekStart),
    admin
      .from("email_suppressions")
      .select("reason")
      .in("reason", ["bounce", "complaint"])
      .gte("created_at", weekStart)
      .limit(10000),
    admin
      .from("funnel_settings")
      .select("promo_daily_cap, promo_cap_day")
      .eq("id", "default")
      .maybeSingle(),
  ]);

  if (sentTodayRes.error) {
    // Without today's count the cap cannot be enforced; fail closed.
    throw new Error(`funnel promo cap: sent-today count failed: ${sentTodayRes.error.message}`);
  }
  const sentToday = sentTodayRes.count ?? 0;

  let bounceRate: number | null = null;
  let complaintRate: number | null = null;
  const sentWeek = sentWeekRes.count ?? 0;
  if (!sentWeekRes.error && !suppressionsRes.error && sentWeek >= 100) {
    const rows = (suppressionsRes.data ?? []) as Array<{ reason: string }>;
    bounceRate = rows.filter((r) => r.reason === "bounce").length / sentWeek;
    complaintRate = rows.filter((r) => r.reason === "complaint").length / sentWeek;
  } else if (sentWeekRes.error || suppressionsRes.error) {
    console.error(
      "[funnel-emails] bounce/complaint feed read failed; holding promo cap at base",
      sentWeekRes.error?.message ?? suppressionsRes.error?.message,
    );
  }

  let dailyCap = PROMO_BASE_DAILY_CAP;
  if (settingsRes.error) {
    console.error(
      "[funnel-emails] promo cap state unreadable (migration 0077 pending?); flat base cap",
      settingsRes.error.message,
    );
  } else {
    const rawDay = settingsRes.data?.promo_cap_day;
    const storedDay =
      rawDay instanceof Date
        ? rawDay.toISOString().slice(0, 10)
        : rawDay && /^\d{4}-\d{2}-\d{2}/.test(String(rawDay))
          ? String(rawDay).slice(0, 10)
          : null;
    const resolved = promoCapForToday({
      storedCap: settingsRes.data?.promo_daily_cap ?? null,
      storedDay,
      todayKey,
      bounceRate,
      complaintRate,
    });
    dailyCap = resolved.cap;
    if (resolved.advance) {
      const { error } = await admin.from("funnel_settings").upsert(
        {
          id: "default",
          promo_daily_cap: dailyCap,
          promo_cap_day: todayKey,
          updated_at: now.toISOString(),
        },
        { onConflict: "id" },
      );
      if (error) {
        // Cap is still enforced for this run; the next run recomputes
        // the same value from the un-advanced state.
        console.error("[funnel-emails] promo cap state write failed", error.message);
      }
    }
  }

  return {
    dailyCap,
    sentToday,
    remainingToday: Math.max(0, dailyCap - sentToday),
    bounceRate,
    complaintRate,
  };
}

/**
 * Daily funnel email engine. Rules enforced here: max one sales email
 * per student per 2 days, stop when the target is bought, stop-sales
 * opt-outs honoured, suppressed addresses never mailed (sendEmail choke
 * point plus an explicit check), copy from true product facts only.
 */
export async function runFunnelEmails(
  admin: DbClient,
  now: Date = new Date(),
  limit?: number,
): Promise<{
  sent: number;
  skipped: number;
  candidates: number;
  logErrors: number;
  dailyCap: number;
  sentToday: number;
  bounceRate: number | null;
  complaintRate: number | null;
}> {
  const { sendEmail } = await import("@/lib/email");
  const { formatLetter } = await import("@/lib/email/format-letter");
  const { filterSuppressedRecipients } = await import("@/lib/email/suppression");

  let catalog = await loadFunnelCatalog(admin);
  const setup = await ensureFunnelSetup(admin, catalog);
  catalog = setup.catalog;
  const map = setup.map;
  const capState = await resolvePromoDailyCap(admin, now);
  const runLimit = Math.min(capState.remainingToday, limit ?? capState.remainingToday);
  const capReport = {
    logErrors: 0,
    dailyCap: capState.dailyCap,
    sentToday: capState.sentToday,
    bounceRate: capState.bounceRate,
    complaintRate: capState.complaintRate,
  };
  if (!catalog.length || runLimit <= 0) {
    return { sent: 0, skipped: 0, candidates: 0, ...capReport };
  }

  const candidates: EmailCandidate[] = [];
  const since = (days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();

  // 1) Bought, upsell not taken: 3 emails over 7 days from day 2.
  const { data: recentTx } = await admin
    .from("transactions")
    .select("student_id, course_id, digital_product_id, created_at, status, amount")
    .eq("status", "success")
    .gt("amount", 0)
    .gte("created_at", since(11))
    .lte("created_at", since(2))
    .not("student_id", "is", null)
    .limit(1000);
  for (const tx of (recentTx ?? []) as Array<Record<string, any>>) {
    const ageDays = (now.getTime() - new Date(tx.created_at).getTime()) / DAY_MS;
    const step = ageDays >= 9 ? 3 : ageDays >= 5 ? 2 : 1;
    const source =
      catalog.find((p) => p.type === "course" && p.id === tx.course_id) ??
      catalog.find((p) => p.type === "digital_product" && p.id === tx.digital_product_id);
    if (!source) continue;
    candidates.push({
      studentId: tx.student_id,
      email: "",
      fullName: null,
      trigger: "post_purchase_upsell",
      step,
      target: source, // placeholder, resolved below against ownership
      sourceTitle: source.title,
      context: "post_purchase",
      dedupeKey: `pp:${tx.student_id}:${source.id}:${step}`,
    });
  }

  // 2) Finished a course: 3 emails over 7 days with the completion offer.
  const { data: completions } = await admin
    .from("enrollments")
    .select("student_id, course_id, completed_at")
    .not("completed_at", "is", null)
    .gte("completed_at", since(8))
    .limit(1000);
  for (const row of (completions ?? []) as Array<Record<string, any>>) {
    const ageDays = (now.getTime() - new Date(row.completed_at).getTime()) / DAY_MS;
    const step = ageDays >= 7 ? 3 : ageDays >= 3 ? 2 : ageDays >= 1 ? 1 : 0;
    if (!step) continue;
    const source = catalog.find((p) => p.type === "course" && p.id === row.course_id);
    if (!source) continue;
    candidates.push({
      studentId: row.student_id,
      email: "",
      fullName: null,
      trigger: "completion",
      step,
      target: source,
      sourceTitle: source.title,
      context: "completion",
      dedupeKey: `comp:${row.student_id}:${source.id}:${step}`,
    });
  }

  // 3) No login for 7 days: comeback, then an offer 3 days later.
  const { data: inactive } = await admin
    .from("profiles")
    .select("id, email, full_name, last_active_at, role")
    .eq("role", "student")
    .not("last_active_at", "is", null)
    .lte("last_active_at", since(7))
    .gte("last_active_at", since(21))
    .limit(1000);
  for (const profile of (inactive ?? []) as Array<Record<string, any>>) {
    const idleDays = (now.getTime() - new Date(profile.last_active_at).getTime()) / DAY_MS;
    const bucket = String(profile.last_active_at).slice(0, 10);
    if (idleDays >= 10) {
      candidates.push({
        studentId: profile.id,
        email: profile.email,
        fullName: profile.full_name,
        trigger: "comeback_offer",
        step: 2,
        target: catalog[0],
        sourceTitle: null,
        context: "comeback",
        dedupeKey: `cb2:${profile.id}:${bucket}`,
      });
    } else {
      candidates.push({
        studentId: profile.id,
        email: profile.email,
        fullName: profile.full_name,
        trigger: "comeback",
        step: 1,
        target: catalog[0],
        sourceTitle: null,
        context: "comeback",
        dedupeKey: `cb1:${profile.id}:${bucket}`,
      });
    }
  }

  // 4) New product launch announcement + reminder 24h before the end,
  // to paid students only.
  const launching = catalog.filter((p) => isLaunchLive(p.launchedAt, now));
  if (launching.length) {
    const { data: buyers } = await admin
      .from("transactions")
      .select("student_id")
      .eq("status", "success")
      .gt("amount", 0)
      .not("student_id", "is", null)
      .limit(5000);
    const buyerIds: string[] = [
      ...new Set<string>((buyers ?? []).map((b: any) => String(b.student_id))),
    ];
    for (const product of launching) {
      const endsInMs = launchEndsAt(product.launchedAt!).getTime() - now.getTime();
      const reminder = endsInMs <= DAY_MS;
      for (const studentId of buyerIds) {
        candidates.push({
          studentId,
          email: "",
          fullName: null,
          trigger: reminder ? "launch_reminder" : "launch",
          step: reminder ? 2 : 1,
          target: product,
          sourceTitle: null,
          context: reminder ? "launch_reminder" : "launch",
          dedupeKey: `launch:${product.id}:${studentId}:${reminder ? 2 : 1}`,
        });
      }
    }
  }

  // Welcome Day3/Day6 for new students. The dedupe row for these
  // triggers needs migration 0077 (0073's check constraint rejected
  // welcome_day3_store / welcome_day6_offer, so they resent every run).
  const { data: newProfiles } = await admin
    .from("profiles")
    .select("id, email, full_name, created_at, role")
    .eq("role", "student")
    .gte("created_at", since(9))
    .lte("created_at", since(3))
    .limit(1000);
  for (const profile of (newProfiles ?? []) as Array<Record<string, any>>) {
    const ageDays = (now.getTime() - new Date(profile.created_at).getTime()) / DAY_MS;
    const step = welcomeStep(ageDays);
    if (!step) continue;
    candidates.push({
      studentId: profile.id,
      email: profile.email,
      fullName: profile.full_name,
      trigger: step === 1 ? "welcome_day3_store" : "welcome_day6_offer",
      step,
      target: catalog[0],
      sourceTitle: null,
      context: "post_purchase",
      dedupeKey: `welcome:${profile.id}:${step}`,
    });
  }
  // Dedupe against the log before doing per-student work.
  const keys = candidates.map((c) => c.dedupeKey);
  const { data: already, error: dedupeError } = keys.length
    ? await admin.from("funnel_email_log").select("dedupe_key").in("dedupe_key", keys)
    : { data: [], error: null };
  if (dedupeError) {
    // Sending without the dedupe read risks duplicate promo email.
    throw new Error(`funnel email dedupe read failed: ${dedupeError.message}`);
  }
  const doneKeys = new Set((already ?? []).map((r: any) => r.dedupe_key));
  const fresh = candidates.filter((c) => !doneKeys.has(c.dedupeKey));

  const { data: optouts } = await admin.from("funnel_email_optouts").select("email, student_id");
  const optoutEmails = new Set((optouts ?? []).map((r: any) => String(r.email).toLowerCase()));
  const optoutStudents = new Set((optouts ?? []).map((r: any) => r.student_id).filter(Boolean));

  let sent = 0;
  let skipped = 0;
  let logErrors = 0;
  const sentThisRun = new Set<string>();

  // Claim the dedupe row before sending. Supabase-style inserts return
  // { error } instead of throwing, so the old try/catch swallowed the
  // 0073 constraint failure and welcome mail resent every 6h. A failed
  // claim now stops the send (dedupe cannot be guaranteed) and is
  // counted in logErrors in the run report.
  const claimLog = async (row: Record<string, unknown>): Promise<boolean> => {
    const { error } = await admin.from("funnel_email_log").insert(row);
    if (error) {
      logErrors += 1;
      console.error(
        "[funnel-emails] funnel_email_log insert failed; not sending",
        row.dedupe_key,
        row.trigger_type,
        error.message,
      );
      return false;
    }
    return true;
  };

  for (const candidate of fresh) {
    if (sent >= runLimit) break;
    if (sentThisRun.has(candidate.studentId)) continue;
    if (optoutStudents.has(candidate.studentId)) {
      skipped += 1;
      continue;
    }
    // Resolve the real target against ownership. Stop on buy.
    const ownedKeys = await loadOwnedKeys(admin, candidate.studentId);
    let target: FunnelProduct | null = null;
    if (candidate.trigger === "launch" || candidate.trigger === "launch_reminder") {
      target = ownedKeys.has(productKey(candidate.target)) ? null : candidate.target;
    } else if (candidate.trigger === "comeback" || candidate.trigger === "comeback_offer") {
      const ownedProducts = catalog.filter((p) => ownedKeys.has(productKey(p)));
      const source = ownedProducts[0];
      target = source
        ? resolveOffer({
            source,
            slot: "upsell",
            catalog,
            map,
            ownedKeys,
            isStudent: true,
            now,
          })?.product ?? null
        : catalog.find((p) => !ownedKeys.has(productKey(p))) ?? null;
      if (source) candidate.sourceTitle = source.title;
    } else {
      const slot: FunnelSlot = candidate.trigger === "completion" ? "completion" : "upsell";
      target =
        resolveOffer({
          source: candidate.target,
          slot,
          catalog,
          map,
          ownedKeys,
          isStudent: true,
          now,
        })?.product ?? null;
    }
    if (!target) {
      await claimLog({
        student_id: candidate.studentId,
        email: candidate.email || "unknown",
        trigger_type: candidate.trigger,
        step: candidate.step,
        dedupe_key: candidate.dedupeKey,
        status: "skipped",
      });
      skipped += 1;
      continue;
    }

    // Profile + student status + 2-day gap.
    let email = candidate.email;
    let fullName = candidate.fullName;
    if (!email) {
      const { data: profile } = await admin
        .from("profiles")
        .select("email, full_name")
        .eq("id", candidate.studentId)
        .maybeSingle();
      email = profile?.email ?? "";
      fullName = profile?.full_name ?? null;
    }
    if (!email || optoutEmails.has(email.toLowerCase())) {
      skipped += 1;
      continue;
    }
    if (!(await isPaidStudent(admin, candidate.studentId, catalog))) {
      skipped += 1;
      continue;
    }
    const { data: lastLog } = await admin
      .from("funnel_email_log")
      .select("created_at")
      .eq("student_id", candidate.studentId)
      .eq("status", "sent")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!emailGapOk(lastLog?.created_at ?? null, now)) {
      skipped += 1;
      continue;
    }
    const { suppressed } = await filterSuppressedRecipients(email);
    if (suppressed.length) {
      skipped += 1;
      continue;
    }

    const quote = quotePrice(target, { isStudent: true, now });
    const firstName = (fullName ?? "there").split(" ")[0];
    const copy = buildFunnelEmailCopy({
      firstName,
      product: target,
      quote,
      context: candidate.context,
      sourceTitle: candidate.sourceTitle,
      now,
    });
    const { productPagePath } = await import("@/lib/product-pages");
    // Email buttons go to the sales page. Only the sales page buy
    // button goes to checkout (with the order bump).
    const detailsUrl = `${siteUrl()}${productPagePath(target, "email")}`;
    const stopUrl = `${siteUrl()}/funnel/stop-sales?email=${encodeURIComponent(email)}`;
    const footerHtml = `<p style="margin:24px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.6;color:#595959">See the full details first: <a href="${detailsUrl}" style="color:#C00000;text-decoration:underline">what is inside, who it is for and the price</a>.</p><p style="margin:12px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.6;color:#595959">You are getting this because you are a DigitalSkillX student. <a href="${stopUrl}" style="color:#595959;text-decoration:underline">Stop sales emails</a>. This stops promotions only. Your course access and account emails continue.</p>`;
    const letter = formatLetter({
      greeting: `Hello ${firstName},`,
      paragraphs: copy.paragraphs,
      signOff: "Talk soon,",
      paymentUrl: detailsUrl,
      buttonLabel: "GET INSTANT ACCESS NOW →",
      subject: copy.subject,
      footerHtml,
    });

    // Claim first (status sent, so today's cap count includes it even
    // if the post-send update fails); a failed send flips it to skipped.
    const claimed = await claimLog({
      student_id: candidate.studentId,
      email,
      trigger_type: candidate.trigger,
      step: candidate.step,
      target_type: target.type,
      target_id: target.id,
      dedupe_key: candidate.dedupeKey,
      status: "sent",
    });
    if (!claimed) {
      skipped += 1;
      continue;
    }

    const result = await sendEmail({
      to: email,
      subject: copy.subject,
      html: letter.html,
      text: `${letter.text}\n\nSee the full details: ${detailsUrl}\nStop sales emails: ${stopUrl}`,
      from: "Bamidele Oyelami <courses@digitalskillx.com>",
      replyTo: "Bamzonline01@gmail.com",
      idempotencyKey: `funnel:${candidate.dedupeKey}`,
      tags: [{ name: "funnel_trigger", value: candidate.trigger }],
    });
    const ok = "messageId" in result && Boolean(result.messageId);
    const { error: logUpdateError } = await admin
      .from("funnel_email_log")
      .update(
        ok
          ? { status: "sent", provider_message_id: (result as { messageId: string }).messageId }
          : { status: "skipped" },
      )
      .eq("dedupe_key", candidate.dedupeKey);
    if (logUpdateError) {
      // The claim row exists, so this cannot resend next run; surface it.
      logErrors += 1;
      console.error(
        "[funnel-emails] funnel_email_log update failed",
        candidate.dedupeKey,
        logUpdateError.message,
      );
    }
    if (ok) {
      sent += 1;
      sentThisRun.add(candidate.studentId);
      await recordFunnelEvent(admin, {
        studentId: candidate.studentId,
        email,
        eventType: "shown",
        surface: "email",
        target: { type: target.type, id: target.id, title: target.title },
      });
    } else {
      skipped += 1;
    }
  }

  return {
    sent,
    skipped,
    candidates: fresh.length,
    ...capReport,
    logErrors,
    sentToday: capState.sentToday + sent,
  };
}

/**
 * Bounce/complaint feed for funnel promo email: match the Resend
 * event to its funnel_email_log row by provider message id, mark the
 * row, and write the global suppression the daily-cap ramp reads
 * (hard bounces and complaints only; soft bounces are recorded on
 * the log row but do not suppress or count against the ramp).
 */
export async function recordFunnelEmailDeliveryEvent(
  admin: DbClient,
  evt: {
    type?: string;
    data?: { email_id?: string; bounce?: { type?: string; message?: string } };
  },
): Promise<{ handled: boolean }> {
  const status =
    evt.type === "email.bounced"
      ? "bounced"
      : evt.type === "email.complained"
        ? "complained"
        : null;
  const messageId = evt.data?.email_id;
  if (!status || !messageId) return { handled: false };
  const { data: row, error } = await admin
    .from("funnel_email_log")
    .select("id, email, status")
    .eq("provider_message_id", messageId)
    .maybeSingle();
  if (error) {
    console.error("[funnel-emails] delivery event lookup failed", error.message);
    return { handled: false };
  }
  if (!row) return { handled: false };

  const { error: updateError } = await admin
    .from("funnel_email_log")
    .update({ status })
    .eq("id", row.id);
  if (updateError) {
    console.error("[funnel-emails] delivery event log update failed", updateError.message);
  }

  const softBounce =
    status === "bounced" && /transient|temporary|soft/i.test(evt.data?.bounce?.type ?? "");
  if (!softBounce && row.email) {
    const { error: suppressionError } = await admin.from("email_suppressions").insert({
      email: String(row.email).toLowerCase(),
      reason: status === "complained" ? "complaint" : "bounce",
      source: "funnel_email",
    });
    if (suppressionError && !/duplicate|unique/i.test(suppressionError.message)) {
      console.error("[funnel-emails] suppression insert failed", suppressionError.message);
    }
  }
  return { handled: true };
}

export { lessonTopicTag, oneClickAllowed, isLaunchLive };
