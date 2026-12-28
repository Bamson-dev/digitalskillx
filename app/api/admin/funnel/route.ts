import { NextResponse, type NextRequest } from "next/server";
import { requireAdminApiAuth } from "@/lib/admin-api-auth";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { paystackTestMode } from "@/lib/paystack";
import {
  aggregateFunnel,
  FUNNEL_SLOTS,
  quotePrice,
  type FunnelEventRow,
  type FunnelSlot,
} from "@/lib/funnel/core";
import {
  countSavedAuthorizations,
  ensureFunnelSetup,
  getFunnelSettings,
  loadFunnelCatalog,
  oneClickTestModePassed,
  saveOfferMapEntry,
  setOneClickEnabled,
} from "@/lib/funnel/server";

export const dynamic = "force-dynamic";

/** Offer map, settings and funnel sales dashboard data. */
export async function GET(request: NextRequest) {
  const limited = await rateLimitedResponse(request, "admin-funnel", 120);
  if (limited) return limited;
  const auth = await requireAdminApiAuth({ lite: true });
  if ("error" in auth) return auth.error;
  const admin = auth.admin;
  try {
    let catalog = await loadFunnelCatalog(admin);
    const setup = await ensureFunnelSetup(admin, catalog);
    catalog = setup.catalog;
    const settings = await getFunnelSettings(admin);
    const { data: events } = await admin
      .from("funnel_events")
      .select("event_type, surface, target_title, amount_ngn, student_id, created_at")
      .order("created_at", { ascending: false })
      .limit(20000);
    const stats = aggregateFunnel((events ?? []) as FunnelEventRow[]);
    return NextResponse.json({
      settings: {
        oneClickEnabled: settings.oneClickEnabled,
        tablesReady: settings.tablesReady,
        paystackTestMode: await paystackTestMode(),
        oneClickTestModePassed: oneClickTestModePassed(),
        // Counts only; authorization codes never leave the server.
        savedAuthorizations: await countSavedAuthorizations(admin),
      },
      products: catalog.map((p) => ({
        type: p.type,
        id: p.id,
        title: p.title,
        publicPriceNgn: p.publicPriceNgn,
        studentPriceNgn: quotePrice(p, { isStudent: true }).priceNgn,
        launchedAt: p.launchedAt,
        launchLive: quotePrice(p, { isStudent: true }).isLaunchPrice,
      })),
      map: setup.map,
      stats,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load funnel." },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const limited = await rateLimitedResponse(request, "admin-funnel-save", 60);
  if (limited) return limited;
  const auth = await requireAdminApiAuth({ lite: true });
  if ("error" in auth) return auth.error;
  const admin = auth.admin;
  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    oneClickEnabled?: boolean;
    sourceType?: string;
    sourceId?: string;
    slot?: string;
    topicTag?: string;
    targetType?: string;
    targetId?: string;
    isActive?: boolean;
    productType?: string;
    productId?: string;
  };
  try {
    if (body.action === "set_one_click") {
      // Gate: ON only after a Paystack test-mode charge has passed
      // (FUNNEL_ONE_CLICK_TEST_MODE_PASSED=true, default OFF). OFF is
      // always allowed. setOneClickEnabled enforces this too.
      if (body.oneClickEnabled && !oneClickTestModePassed()) {
        return NextResponse.json(
          {
            error:
              "One-click cannot be switched ON until a Paystack test-mode charge has passed. " +
              "Run the test, then set FUNNEL_ONE_CLICK_TEST_MODE_PASSED=true in the server environment.",
          },
          { status: 403 },
        );
      }
      await setOneClickEnabled(admin, Boolean(body.oneClickEnabled));
      return NextResponse.json({ ok: true, oneClickEnabled: Boolean(body.oneClickEnabled) });
    }
    if (body.action === "save_map") {
      if (
        (body.sourceType !== "course" && body.sourceType !== "digital_product") ||
        (body.targetType !== "course" && body.targetType !== "digital_product") ||
        !body.sourceId ||
        !body.targetId ||
        !FUNNEL_SLOTS.includes(body.slot as FunnelSlot)
      ) {
        return NextResponse.json({ error: "Choose a source, slot and target product." }, { status: 400 });
      }
      if (body.sourceType === body.targetType && body.sourceId === body.targetId) {
        return NextResponse.json({ error: "A product cannot offer itself." }, { status: 400 });
      }
      await saveOfferMapEntry(admin, {
        sourceType: body.sourceType,
        sourceId: body.sourceId,
        slot: body.slot as FunnelSlot,
        topicTag: (body.topicTag ?? "").trim().toLowerCase().slice(0, 40),
        targetType: body.targetType,
        targetId: body.targetId,
        isAuto: false,
        isActive: body.isActive !== false,
      });
      return NextResponse.json({ ok: true });
    }
    if (body.action === "start_launch") {
      if (
        (body.productType !== "course" && body.productType !== "digital_product") ||
        !body.productId
      ) {
        return NextResponse.json({ error: "Choose a product." }, { status: 400 });
      }
      const { error } = await admin.from("funnel_product_launches").upsert(
        {
          product_type: body.productType,
          product_id: body.productId,
          launched_at: new Date().toISOString(),
        },
        { onConflict: "product_type,product_id" },
      );
      if (error) throw new Error(error.message);
      return NextResponse.json({ ok: true });
    }
    if (body.action === "end_launch") {
      const { error } = await admin
        .from("funnel_product_launches")
        .delete()
        .eq("product_type", body.productType ?? "")
        .eq("product_id", body.productId ?? "");
      if (error) throw new Error(error.message);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Save failed." },
      { status: 500 },
    );
  }
}
