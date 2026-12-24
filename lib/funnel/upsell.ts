import "server-only";
import type { DbClient } from "@/lib/db/client";
import { productKey, quotePrice, type FunnelProduct, type PriceQuote } from "@/lib/funnel/core";
import {
  captureSavedAuthorization,
  ensureFunnelSetup,
  findProduct,
  getFunnelSettings,
  loadFunnelCatalog,
  loadOwnedKeys,
  loadSavedAuthorization,
  oneClickAllowed,
  recordFunnelEvent,
  resolveOffer,
} from "@/lib/funnel/server";
import { readFunnelMeta } from "@/lib/commerce-fulfillment";

export type UpsellSession = {
  id: string;
  baseReference: string;
  studentId: string | null;
  email: string;
  fullName: string | null;
  sourceType: string | null;
  sourceId: string | null;
  stage: "upsell" | "downsell" | "done";
  upsellTargetType: string | null;
  upsellTargetId: string | null;
  downsellTargetType: string | null;
  downsellTargetId: string | null;
  cardLast4: string | null;
};

function rowToSession(r: Record<string, any>): UpsellSession {
  return {
    id: r.id,
    baseReference: r.base_reference,
    studentId: r.student_id ?? null,
    email: r.email,
    fullName: r.full_name ?? null,
    sourceType: r.source_type ?? null,
    sourceId: r.source_id ?? null,
    stage: r.stage,
    upsellTargetType: r.upsell_target_type ?? null,
    upsellTargetId: r.upsell_target_id ?? null,
    downsellTargetType: r.downsell_target_type ?? null,
    downsellTargetId: r.downsell_target_id ?? null,
    cardLast4: r.card_last4 ?? null,
  };
}

export async function loadUpsellSession(
  admin: DbClient,
  sessionId: string,
): Promise<UpsellSession | null> {
  const { data } = await admin
    .from("funnel_upsell_sessions")
    .select("*")
    .eq("id", sessionId)
    .maybeSingle();
  return data ? rowToSession(data) : null;
}

/**
 * Create (or load) the post-payment sequence for a verified base
 * payment: one upsell, then at most one downsell if declined. Targets
 * come from the offer map for the product just bought, skipping
 * anything already owned, including what was in the base payment.
 */
export async function ensureUpsellSession(
  admin: DbClient,
  baseReference: string,
): Promise<UpsellSession | null> {
  const { data: existing } = await admin
    .from("funnel_upsell_sessions")
    .select("*")
    .eq("base_reference", baseReference)
    .maybeSingle();
  if (existing) return rowToSession(existing);

  const { data: tx } = await admin
    .from("transactions")
    .select("student_id, course_id, digital_product_id, status, provider_data, paystack_data")
    .eq("reference", baseReference)
    .maybeSingle();
  if (!tx || tx.status !== "success") return null;

  const meta = readFunnelMeta(tx.provider_data ?? tx.paystack_data);
  // Max one upsell plus one downsell per purchase sequence: paying for
  // an upsell or downsell never starts another sequence.
  if (meta?.items.some((i) => i.surface === "upsell" || i.surface === "downsell")) {
    return null;
  }
  const pending =
    tx.provider_data && typeof tx.provider_data === "object"
      ? (tx.provider_data as Record<string, unknown>)
      : {};
  const email = String(pending.checkout_email ?? "").toLowerCase();
  const fullName = typeof pending.checkout_full_name === "string" ? pending.checkout_full_name : null;
  const studentId: string | null = tx.student_id ?? null;
  if (!email && studentId) {
    const { data: profile } = await admin
      .from("profiles")
      .select("email, full_name")
      .eq("id", studentId)
      .maybeSingle();
    if (profile?.email) {
      return ensureUpsellSessionWithBuyer(admin, {
        baseReference,
        tx,
        meta,
        email: profile.email,
        fullName: profile.full_name ?? fullName,
        studentId,
      });
    }
  }
  if (!email) return null;
  return ensureUpsellSessionWithBuyer(admin, {
    baseReference,
    tx,
    meta,
    email,
    fullName,
    studentId,
  });
}

async function ensureUpsellSessionWithBuyer(
  admin: DbClient,
  args: {
    baseReference: string;
    tx: Record<string, any>;
    meta: ReturnType<typeof readFunnelMeta>;
    email: string;
    fullName: string | null;
    studentId: string | null;
  },
): Promise<UpsellSession | null> {
  const { admin: db } = { admin };
  let catalog = await loadFunnelCatalog(db);
  const setup = await ensureFunnelSetup(db, catalog);
  catalog = setup.catalog;

  const boughtKeys = new Set<string>(
    (args.meta?.items ?? []).map((i) => `${i.type}:${i.id}`),
  );
  const sourceProduct =
    (args.meta?.source_type && args.meta?.source_id
      ? findProduct(catalog, args.meta.source_type as "course" | "digital_product", args.meta.source_id)
      : null) ??
    (args.tx.course_id ? findProduct(catalog, "course", args.tx.course_id) : null) ??
    (args.tx.digital_product_id
      ? findProduct(catalog, "digital_product", args.tx.digital_product_id)
      : null) ??
    (args.meta?.items[0]
      ? findProduct(catalog, args.meta.items[0].type, args.meta.items[0].id)
      : null);
  if (!sourceProduct) return null;

  const ownedKeys = await loadOwnedKeys(db, args.studentId);
  for (const k of boughtKeys) ownedKeys.add(k);
  // The buyer has now paid at least once, so student pricing applies.
  const upsell = resolveOffer({
    source: sourceProduct,
    slot: "upsell",
    catalog,
    map: setup.map,
    ownedKeys,
    isStudent: true,
    excludeKeys: boughtKeys,
  });
  const downsell = upsell
    ? resolveOffer({
        source: sourceProduct,
        slot: "downsell",
        catalog,
        map: setup.map,
        ownedKeys,
        isStudent: true,
        excludeKeys: new Set([...boughtKeys, productKey(upsell.product)]),
      })
    : null;

  const captured = await captureSavedAuthorization(
    db,
    args.baseReference,
    args.studentId,
    args.email,
  );

  const { data, error } = await db
    .from("funnel_upsell_sessions")
    .insert({
      base_reference: args.baseReference,
      student_id: args.studentId,
      email: args.email,
      full_name: args.fullName,
      source_type: sourceProduct.type,
      source_id: sourceProduct.id,
      stage: upsell ? "upsell" : "done",
      upsell_target_type: upsell?.product.type ?? null,
      upsell_target_id: upsell?.product.id ?? null,
      downsell_target_type: downsell?.product.type ?? null,
      downsell_target_id: downsell?.product.id ?? null,
      card_last4: captured.last4,
    })
    .select("*")
    .maybeSingle();
  if (error || !data) {
    const { data: raced } = await db
      .from("funnel_upsell_sessions")
      .select("*")
      .eq("base_reference", args.baseReference)
      .maybeSingle();
    return raced ? rowToSession(raced) : null;
  }
  const session = rowToSession(data);
  if (upsell) {
    await recordFunnelEvent(db, {
      studentId: args.studentId,
      email: args.email,
      eventType: "shown",
      surface: "upsell",
      source: { type: sourceProduct.type, id: sourceProduct.id },
      target: { type: upsell.product.type, id: upsell.product.id, title: upsell.product.title },
    });
  }
  return session;
}

export type CurrentOffer = {
  product: FunnelProduct;
  quote: PriceQuote;
  stage: "upsell" | "downsell";
  oneClick: boolean;
  cardLast4: string | null;
};

/** The offer to show for the session's current stage, re-checked live. */
export async function currentSessionOffer(
  admin: DbClient,
  session: UpsellSession,
): Promise<CurrentOffer | null> {
  if (session.stage === "done") return null;
  const stage = session.stage;
  const targetType = stage === "upsell" ? session.upsellTargetType : session.downsellTargetType;
  const targetId = stage === "upsell" ? session.upsellTargetId : session.downsellTargetId;
  if (!targetType || !targetId) return null;

  let catalog = await loadFunnelCatalog(admin);
  const setup = await ensureFunnelSetup(admin, catalog);
  catalog = setup.catalog;
  const ownedKeys = await loadOwnedKeys(admin, session.studentId);
  let product = findProduct(catalog, targetType as "course" | "digital_product", targetId);

  if (!product || ownedKeys.has(productKey(product))) {
    // Mapped target now owned or gone: next best unowned for this slot.
    const source =
      session.sourceType && session.sourceId
        ? findProduct(catalog, session.sourceType as "course" | "digital_product", session.sourceId)
        : null;
    if (!source) return null;
    const resolved = resolveOffer({
      source,
      slot: stage,
      catalog,
      map: setup.map,
      ownedKeys,
      isStudent: true,
    });
    if (!resolved) return null;
    product = resolved.product;
  }

  const [settings, saved] = await Promise.all([
    getFunnelSettings(admin),
    loadSavedAuthorization(admin, session.studentId),
  ]);
  return {
    product,
    quote: quotePrice(product, { isStudent: true }),
    stage,
    oneClick: oneClickAllowed({
      settingEnabled: settings.oneClickEnabled,
      hasReusableAuthorization: Boolean(saved?.reusable),
    }),
    cardLast4: saved?.last4 ?? session.cardLast4,
  };
}

export async function advanceSession(
  admin: DbClient,
  session: UpsellSession,
  nextStage: "downsell" | "done",
): Promise<void> {
  await admin
    .from("funnel_upsell_sessions")
    .update({ stage: nextStage, updated_at: new Date().toISOString() })
    .eq("id", session.id);
}
