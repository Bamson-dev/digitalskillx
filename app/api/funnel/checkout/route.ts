import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { readImpersonation } from "@/lib/impersonation";
import { isValidStudentEmail } from "@/lib/admin-student-onboarding";
import { bundlePriceForProducts, productKey, quotePrice, type FunnelSurface } from "@/lib/funnel/core";
import {
  ensureFunnelSetup,
  findProduct,
  findStudentByEmail,
  funnelCheckoutCookie,
  initializeFunnelCheckout,
  isPaidStudent,
  loadFunnelCatalog,
  loadOwnedKeys,
  recordFunnelEvent,
  resolveOffer,
  type FunnelCheckoutItem,
} from "@/lib/funnel/server";

export const dynamic = "force-dynamic";

const SURFACES: FunnelSurface[] = [
  "store", "lesson", "completion", "email", "checkout", "bundle",
];

/**
 * Funnel checkout. Body: { product: "course:<id>" | "digital_product:<id>",
 * includeBump?: boolean, bundle?: boolean, surface?, email?, fullName? }.
 * Prices and the bump target are resolved on the server from the offer
 * map. Students (one paid purchase or more) get the student price,
 * everyone else pays the public price. One payment for main + bump.
 */
export async function POST(request: NextRequest) {
  const limited = await rateLimitedResponse(request, "funnel-checkout", 30);
  if (limited) return limited;
  try {
    await bootstrapRuntimeSecrets();
    const admin = await createAdminClientAsync();
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    const body = (await request.json().catch(() => ({}))) as {
      product?: string;
      includeBump?: boolean;
      bundle?: boolean;
      surface?: string;
      email?: string;
      fullName?: string;
      phone?: string;
      currency?: string;
    };
    const surface: FunnelSurface = SURFACES.includes(body.surface as FunnelSurface)
      ? (body.surface as FunnelSurface)
      : "checkout";

    const imp = user ? await readImpersonation().catch(() => null) : null;
    let studentId: string | null = imp && imp.adminId === user!.id ? imp.studentId : user?.id ?? null;
    let email = "";
    let fullName = "";
    if (studentId) {
      const { data: profile } = await admin
        .from("profiles")
        .select("email, full_name")
        .eq("id", studentId)
        .maybeSingle();
      email = profile?.email ?? user?.email ?? "";
      fullName = profile?.full_name ?? "";
    }
    if (!email && body.email?.trim()) {
      email = body.email.trim().toLowerCase();
      fullName = body.fullName?.trim() ?? fullName;
      const existing = await findStudentByEmail(admin, email);
      if (existing) {
        studentId = existing.id;
        fullName = fullName || existing.full_name || "";
      }
    }
    if (!isValidStudentEmail(email)) {
      return NextResponse.json({ error: "Enter your email address before checkout." }, { status: 400 });
    }
    if (fullName.trim().length < 2) {
      return NextResponse.json({ error: "Enter your full name before checkout." }, { status: 400 });
    }

    let catalog = await loadFunnelCatalog(admin);
    const setup = await ensureFunnelSetup(admin, catalog);
    catalog = setup.catalog;
    const [ownedKeys, student] = await Promise.all([
      loadOwnedKeys(admin, studentId),
      isPaidStudent(admin, studentId, catalog),
    ]);

    const items: FunnelCheckoutItem[] = [];
    let source: { type: "course" | "digital_product"; id: string } | null = null;

    if (body.bundle) {
      if (!student) {
        return NextResponse.json(
          { error: "The complete collection price is for students who have bought before." },
          { status: 403 },
        );
      }
      const unowned = catalog.filter((p) => !ownedKeys.has(productKey(p)));
      if (unowned.length < 2) {
        return NextResponse.json({ error: "You already own almost everything." }, { status: 400 });
      }
      const publicTotal = unowned.reduce((s, p) => s + p.publicPriceNgn, 0);
      const total = bundlePriceForProducts(unowned);
      // Split the bundle total across items so revenue attribution adds
      // up to the amount actually charged.
      let allocated = 0;
      unowned.forEach((p, i) => {
        const share =
          i === unowned.length - 1
            ? total - allocated
            : Math.round((p.publicPriceNgn / publicTotal) * total);
        allocated += share;
        items.push({ product: p, surface: "bundle", priceNgn: share });
      });
    } else {
      const raw = String(body.product ?? "").trim();
      const [maybeType, ...rest] = raw.split(":");
      const product =
        maybeType === "course" || maybeType === "digital_product"
          ? findProduct(catalog, maybeType, rest.join(":"))
          : catalog.find((p) => p.id === raw) ?? null;
      if (!product) {
        return NextResponse.json({ error: "Choose a product to buy." }, { status: 400 });
      }
      if (!product) {
        return NextResponse.json({ error: "This product is not available." }, { status: 404 });
      }
      if (ownedKeys.has(productKey(product))) {
        return NextResponse.json({ error: "You already own this product." }, { status: 400 });
      }
      source = { type: product.type, id: product.id };
      items.push({
        product,
        surface,
        priceNgn: quotePrice(product, { isStudent: student }).priceNgn,
      });

      if (body.includeBump) {
        const bump = resolveOffer({
          source: product,
          slot: "bump",
          catalog,
          map: setup.map,
          ownedKeys,
          isStudent: student,
          excludeKeys: new Set([productKey(product)]),
        });
        if (bump) {
          items.push({ product: bump.product, surface: "bump", priceNgn: bump.quote.priceNgn });
          await recordFunnelEvent(admin, {
            studentId,
            email,
            eventType: "clicked",
            surface: "bump",
            source,
            target: { type: bump.product.type, id: bump.product.id, title: bump.product.title },
          });
        }
      }
    }

    const checkout = await initializeFunnelCheckout({
      admin,
      studentId,
      email,
      fullName,
      phone: typeof body.phone === "string" ? body.phone.slice(0, 20) : null,
      items,
      source,
      // Paystack appends ?reference= to the callback; the after page
      // verifies the payment server-side before showing the upsell.
      callbackPath: "/funnel/after",
      currency: body.currency==="USD"?"USD":"NGN",
      isStudent: student,
    });
    const response = NextResponse.json({
      authorizationUrl: checkout.authorizationUrl,
      reference: checkout.reference,
      totalNgn: checkout.totalNgn,
    });
    const cookie = funnelCheckoutCookie(checkout.reference, email);
    response.cookies.set(cookie.name, cookie.value, cookie.options);
    return response;
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Checkout could not start." },
      { status: 500 },
    );
  }
}
