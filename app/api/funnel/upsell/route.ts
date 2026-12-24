import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import { completePaidCheckout } from "@/lib/guest-checkout";
import { CHECKOUT_REF_COOKIE, hashCheckoutBinding } from "@/lib/checkout-binding";
import {
  chargeOneClick,
  funnelCheckoutCookie,
  getFunnelSettings,
  initializeFunnelCheckout,
  loadSavedAuthorization,
  oneClickAllowed,
  recordFunnelEvent,
} from "@/lib/funnel/server";
import {
  advanceSession,
  currentSessionOffer,
  loadUpsellSession,
} from "@/lib/funnel/upsell";

export const dynamic = "force-dynamic";

/**
 * Post-payment upsell actions. Nothing is ever charged without an
 * explicit tap on "Yes, add it" (action=accept), and a session can show
 * at most one upsell and one downsell. Declining the upsell shows the
 * downsell once; declining that ends the sequence.
 *
 * Accept paths:
 * - One-click ON (admin setting) with a reusable saved card: charge the
 *   saved authorization, verify, fulfil.
 * - Otherwise: prefilled Paystack checkout (card, bank, USSD).
 */
export async function POST(request: NextRequest) {
  const limited = await rateLimitedResponse(request, "funnel-upsell", 30);
  if (limited) return limited;
  try {
    await bootstrapRuntimeSecrets();
    const admin = await createAdminClientAsync();
    const body = (await request.json().catch(() => ({}))) as {
      sessionId?: string;
      action?: string;
    };
    if (!body.sessionId || (body.action !== "accept" && body.action !== "decline")) {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }
    const session = await loadUpsellSession(admin, body.sessionId);
    if (!session) return NextResponse.json({ error: "Offer not found." }, { status: 404 });
    if (session.stage === "done") {
      return NextResponse.json({ done: true, next: "/dashboard" });
    }

    // The tap must come from the buyer: signed-in owner, or the browser
    // that started the base checkout (binding cookie).
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const cookieBinding = request.cookies.get(CHECKOUT_REF_COOKIE)?.value ?? null;
    const ownsSession = Boolean(user && session.studentId && user.id === session.studentId);
    const cookieOk = Boolean(
      cookieBinding &&
        cookieBinding === hashCheckoutBinding(session.baseReference, session.email),
    );
    if (!ownsSession && !cookieOk) {
      return NextResponse.json(
        { error: "Log in with the email used at checkout to continue." },
        { status: 403 },
      );
    }

    const offer = await currentSessionOffer(admin, session);
    if (!offer) {
      await advanceSession(admin, session, "done");
      return NextResponse.json({ done: true, next: "/dashboard" });
    }
    const source =
      session.sourceType && session.sourceId
        ? { type: session.sourceType as "course" | "digital_product", id: session.sourceId }
        : null;

    if (body.action === "decline") {
      await recordFunnelEvent(admin, {
        studentId: session.studentId,
        email: session.email,
        eventType: "declined",
        surface: offer.stage,
        source,
        target: { type: offer.product.type, id: offer.product.id, title: offer.product.title },
      });
      if (offer.stage === "upsell" && session.downsellTargetId) {
        await advanceSession(admin, session, "downsell");
        const nextSession = { ...session, stage: "downsell" as const };
        const downsell = await currentSessionOffer(admin, nextSession);
        if (downsell) {
          await recordFunnelEvent(admin, {
            studentId: session.studentId,
            email: session.email,
            eventType: "shown",
            surface: "downsell",
            source,
            target: {
              type: downsell.product.type,
              id: downsell.product.id,
              title: downsell.product.title,
            },
          });
          return NextResponse.json({ stage: "downsell" });
        }
      }
      await advanceSession(admin, session, "done");
      return NextResponse.json({ done: true, next: "/dashboard" });
    }

    // Accept: the only path that can charge, and only on this tap.
    await recordFunnelEvent(admin, {
      studentId: session.studentId,
      email: session.email,
      eventType: "clicked",
      surface: offer.stage,
      source,
      target: { type: offer.product.type, id: offer.product.id, title: offer.product.title },
    });
    const item = {
      product: offer.product,
      surface: offer.stage,
      priceNgn: offer.quote.priceNgn,
    };
    const [settings, saved] = await Promise.all([
      getFunnelSettings(admin),
      loadSavedAuthorization(admin, session.studentId),
    ]);

    if (
      session.studentId &&
      saved &&
      oneClickAllowed({
        settingEnabled: settings.oneClickEnabled,
        hasReusableAuthorization: saved.reusable,
      })
    ) {
      const { reference } = await chargeOneClick({
        admin,
        studentId: session.studentId,
        email: session.email,
        fullName: session.fullName ?? "",
        authorizationCode: saved.authorizationCode,
        item,
        source,
      });
      const result = await completePaidCheckout(reference);
      if (!result.ok) {
        return NextResponse.json(
          { error: "Payment could not be verified yet. Check your dashboard in a moment." },
          { status: 409 },
        );
      }
      await advanceSession(admin, session, "done");
      return NextResponse.json({ done: true, charged: true, next: "/dashboard" });
    }

    const checkout = await initializeFunnelCheckout({
      admin,
      studentId: session.studentId,
      email: session.email,
      fullName: session.fullName ?? "",
      items: [item],
      source,
      callbackPath: "/funnel/after",
    });
    await advanceSession(admin, session, "done");
    const response = NextResponse.json({
      authorizationUrl: checkout.authorizationUrl,
      reference: checkout.reference,
    });
    const cookie = funnelCheckoutCookie(checkout.reference, session.email);
    response.cookies.set(cookie.name, cookie.value, cookie.options);
    return response;
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Something went wrong. Try again." },
      { status: 500 },
    );
  }
}
