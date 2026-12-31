import { usdPublicPrice } from "@/lib/usd-pricing";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClientAsync } from "@/lib/supabase/admin";
import { bootstrapRuntimeSecrets } from "@/lib/bootstrap-runtime-secrets";
import { fetchPublishedCourseById } from "@/lib/published-courses";
import { initializeTransaction, generateReference, paystackConfigured } from "@/lib/paystack";
import {
  isCatalogCourseFree,
  isCourseFree,
  nairaToKobo,
  type CurrencyCode,
} from "@/lib/currency";
import { siteUrl } from "@/lib/org";
import { rateLimitedResponse } from "@/lib/api-rate-limit";
import {
  resolveOrCreateStudentForPurchase,
} from "@/lib/guest-checkout";
import { isValidStudentEmail, syncStudentCourseAccess, findProfileByEmail } from "@/lib/admin-student-onboarding";
import { sendWelcomeEmailIfNeeded } from "@/lib/system-email-triggers";
import { CHECKOUT_REF_COOKIE, checkoutRefCookieOptions, hashCheckoutBinding } from "@/lib/checkout-binding";
import { runAutomations } from "@/lib/automation";
import { secureLog } from "@/lib/secure-log";
import type { Json } from "@/types/database";
import { captureCheckoutAttempt } from "@/lib/payment-recovery/hooks";
import { bachsConfigured } from "@/lib/env-bachs";
import {
  generateBachsReference,
  resolveGatewayRoute,
  type GatewayRoute,
} from "@/lib/payments/bachs-core";
import { createBachsCheckoutSession } from "@/lib/payments/bachs";
import { alertBachsOwner } from "@/lib/payments/bachs-alerts-server";
import { isStagingServer, STAGING_PAYMENTS_OFF_MESSAGE } from "@/lib/staging-guard-server";

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request: NextRequest) {
  try {
    const limited = await rateLimitedResponse(request, "payments-initialize", 30);
    if (limited) return limited;

    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    let body: {
      courseId?: string;
      offerId?: string;
      bundleId?: string;
      learningPathId?: string;
      couponCode?: string;
      currency?: CurrencyCode;
      email?: string;
      fullName?: string;
      phone?: string;
      completedLessonNumbers?: string[];
      attribution?: Record<string, string>;
      provider?: string;
    };
    try {
      body = await request.json();
    } catch {
      return jsonError("Invalid request body.", 400);
    }

    if (!body.courseId && !body.offerId && !body.bundleId && !body.learningPathId) {
      return jsonError("courseId, offerId, bundleId, or learningPathId is required", 400);
    }

    // Dual gateway (migration 0064): the gateway is decided by CURRENCY,
    // not by buyer preference — Paystack = NGN only, Bachs = USD only
    // (see resolveGatewayRoute in lib/payments/bachs-core.ts, applied to
    // course checkouts below once the course row is loaded). What is
    // validated here, before any product branch runs: the provider string
    // itself, and that Bachs never attaches to bundle/offer/certificate
    // checkouts (those stay Paystack in this release).
    const provider: "paystack" | "bachs" =
      body.provider === "bachs" ? "bachs" : "paystack";
    if (body.provider !== undefined && body.provider !== "paystack" && body.provider !== "bachs") {
      return jsonError("Unknown payment provider.", 400);
    }
    if (provider === "bachs" && (body.offerId || body.bundleId || body.learningPathId)) {
      return jsonError("Bachs checkout is available for individual courses only.", 400);
    }

    /** Optional sales attribution — string-only, never secrets/cards. */
    const attribution: Record<string, string> = {};
    if (body.attribution && typeof body.attribution === "object") {
      for (const [k, v] of Object.entries(body.attribution)) {
        if (!k || k.length > 64) continue;
        if (/password|token|secret|card|cvv|cvc|authorization/i.test(k)) continue;
        if (typeof v === "string" && v.trim()) attribution[k] = v.trim().slice(0, 200);
      }
    }

    const requestedCurrency: CurrencyCode = body.currency === "USD" ? "USD" : "NGN";
    // USD course purchases route to Bachs (resolved against the course row
    // below). Learning-path certificates keep their existing fixed regional
    // USD Paystack path; bundles/offers stay NGN-only, so a USD request
    // against them is rejected explicitly instead of silently downgraded.
    if (requestedCurrency === "USD" && !body.learningPathId && (body.offerId || body.bundleId)) {
      return jsonError("Dollar (USD) payments are available for individual courses only.", 400);
    }

    await bootstrapRuntimeSecrets();
    const admin = await createAdminClientAsync(supabase);

    let profile: { email: string; full_name: string | null } | null = null;
    if (user) {
      const { data: p } = await admin
        .from("profiles")
        .select("email, full_name")
        .eq("id", user.id)
        .single();
      profile = p;
    }

    if (body.learningPathId) {
      const { initializeLearningPathCertificateCheckout } = await import(
        "@/lib/learn-certificate-checkout"
      );
      return initializeLearningPathCertificateCheckout({
        admin,
        userId: user?.id ?? null,
        profile,
        body: {
          learningPathId: body.learningPathId,
          email: body.email,
          fullName: body.fullName,
          phone: body.phone,
          completedLessonNumbers: Array.isArray(body.completedLessonNumbers)
            ? body.completedLessonNumbers.map(String)
            : undefined,
          currency: requestedCurrency,
        },
      });
    }

    if (body.offerId || body.bundleId) {
      const { initializeCommerceCheckout } = await import("@/lib/commerce-checkout-initialize");
      return initializeCommerceCheckout({
        admin,
        userId: user?.id ?? null,
        profile,
        body: {
          offerId: body.offerId,
          bundleId: body.bundleId,
          couponCode: body.couponCode,
          email: body.email,
          fullName: body.fullName,
          phone: body.phone,
          attribution,
        },
      });
    }

    if (!body.courseId) {
      return jsonError("courseId is required", 400);
    }

    const course = await fetchPublishedCourseById<{
      id: string;
      title: string;
      price_ngn: number;
      price_usd: number;
      visibility: string;
      enrollment_type: string;
      is_coming_soon: boolean;
    }>(body.courseId, "id, title, price_ngn, price_usd, visibility, enrollment_type, is_coming_soon");

    if (!course || course.visibility !== "published") {
      return jsonError("Course not available for enrollment.", 404);
    }

    if (course.is_coming_soon) {
      return jsonError("This course is coming soon. Enrollment opens when content is ready.", 403);
    }

    if (course.enrollment_type !== "open") {
      return jsonError("This course requires admin enrollment. Contact support to join.", 403);
    }

    const studentIdForEnrollment = user?.id ?? null;
    let canonicalStudentId = studentIdForEnrollment;

    if (studentIdForEnrollment) {
      try {
        canonicalStudentId = await syncStudentCourseAccess(admin, {
          authUserId: studentIdForEnrollment,
          profileEmail: profile?.email,
        });
      } catch (err) {
        console.error("[payments/initialize] syncStudentCourseAccess failed", err);
        canonicalStudentId = studentIdForEnrollment;
      }

      const { data: enrollment } = await admin
        .from("enrollments")
        .select("id")
        .eq("student_id", canonicalStudentId)
        .eq("course_id", course.id)
        .maybeSingle();

      if (enrollment) {
        return NextResponse.json({ enrolled: true });
      }
    }

    // Currency → gateway routing for PAID course checkout. `price_usd` is
    // an independent stored price (set per course in admin): a USD buyer
    // is charged exactly that amount via Bachs; it is never derived from
    // the naira price. Fully-free courses (no price in either currency)
    // skip routing entirely and keep the historical free-enrol flow.
    let gatewayRoute: GatewayRoute | null = null;
    if (!isCatalogCourseFree(course)) {
      const needsBachs = provider === "bachs" || requestedCurrency === "USD";
      gatewayRoute = resolveGatewayRoute({
        provider: body.provider,
        currency: requestedCurrency,
        priceUsd: usdPublicPrice({publicPriceNgn:course.price_ngn,priceUsd:course.price_usd}) ?? 0,
        bachsConfigured: needsBachs ? await bachsConfigured() : false,
      });
      if (!gatewayRoute.ok) {
        return jsonError(gatewayRoute.error, gatewayRoute.status);
      }
    }
    const activeProvider: "paystack" | "bachs" = gatewayRoute?.provider ?? "paystack";
    const chargeCurrency: CurrencyCode = gatewayRoute?.currency ?? "NGN";

    if (activeProvider !== "bachs" && isCourseFree(course, "NGN")) {
      if (canonicalStudentId) {
        const { error: enrollError } = await admin.from("enrollments").insert({
          student_id: canonicalStudentId,
          course_id: course.id,
          source: "self",
        });

        if (enrollError && !enrollError.message.toLowerCase().includes("duplicate")) {
          return jsonError(enrollError.message, 500);
        }

        try {
          await runAutomations("course_enrolled", {
            studentId: canonicalStudentId,
            courseId: course.id,
          });
        } catch (err) {
          console.error("[payments/initialize] free enroll automation", err);
        }

        if (profile?.email) {
          void sendWelcomeEmailIfNeeded({
            studentId: canonicalStudentId,
            fullName: profile.full_name ?? "there",
            email: profile.email,
            checkoutCourseId: course.id,
          });
        }

        return NextResponse.json({ enrolled: true });
      }

      const guestEmail = body.email?.trim().toLowerCase() ?? "";
      const guestName = body.fullName?.trim() ?? "";
      if (!isValidStudentEmail(guestEmail)) {
        return jsonError("Enter your email address to enroll in this free course.", 400);
      }
      if (guestName.length < 2) {
        return jsonError("Enter your full name to enroll.", 400);
      }

      const resolved = await resolveOrCreateStudentForPurchase(admin, {
        email: guestEmail,
        fullName: guestName,
      });

      const { data: existingEnrollment } = await admin
        .from("enrollments")
        .select("id")
        .eq("student_id", resolved.studentId)
        .eq("course_id", course.id)
        .maybeSingle();

      if (!existingEnrollment) {
        const { error: enrollError } = await admin.from("enrollments").insert({
          student_id: resolved.studentId,
          course_id: course.id,
          source: "self",
        });
        if (enrollError && !enrollError.message.toLowerCase().includes("duplicate")) {
          return jsonError(enrollError.message, 500);
        }
        try {
          await runAutomations("course_enrolled", {
            studentId: resolved.studentId,
            courseId: course.id,
          });
        } catch (err) {
          console.error("[payments/initialize] free guest automation", err);
        }
      }

      void sendWelcomeEmailIfNeeded({
        studentId: resolved.studentId,
        fullName: resolved.fullName,
        email: resolved.email,
        password: resolved.password,
        checkoutCourseId: course.id,
      });

      return NextResponse.json({
        enrolled: true,
        isNewAccount: resolved.isNewAccount,
        buyerEmail: resolved.email,
      });
    }

    // Bachs availability was already enforced by resolveGatewayRoute (503
    // with a buyer-facing message). Paystack keeps its existing check.
    if (isStagingServer() || (activeProvider === "paystack" && !(await paystackConfigured()))) {
      return jsonError(STAGING_PAYMENTS_OFF_MESSAGE, 503);
    }

    // Minor units of the ROUTED currency: kobo from price_ngn for
    // Paystack, cents from the course's stored price_usd for Bachs.
    const chargeAmount =
      gatewayRoute?.provider === "bachs"
        ? gatewayRoute.amountMinor
        : nairaToKobo(course.price_ngn);
    if (chargeAmount <= 0) {
      return jsonError("Course price is not set.", 400);
    }

    let checkoutEmail = profile?.email?.trim().toLowerCase() ?? "";
    let checkoutName = profile?.full_name?.trim() ?? "";

    if (!checkoutEmail && body.email?.trim()) {
      checkoutEmail = body.email.trim().toLowerCase();
      checkoutName = body.fullName?.trim() ?? checkoutName;
    }

    if (!studentIdForEnrollment || !profile?.email) {
      if (!isValidStudentEmail(checkoutEmail)) {
        return jsonError("Enter your email address before checkout.", 400);
      }
      if (checkoutName.length < 2) {
        return jsonError("Enter your full name before checkout.", 400);
      }
    } else if (!checkoutEmail) {
      return jsonError("Add an email address to your profile before enrolling.", 400);
    }

    // Guest / email path: block double-charge when already enrolled under that email.
    if (isValidStudentEmail(checkoutEmail)) {
      const existingProfile = await findProfileByEmail(admin, checkoutEmail);
      if (existingProfile) {
        let enrollStudentId = existingProfile.id;
        try {
          enrollStudentId = await syncStudentCourseAccess(admin, {
            authUserId: existingProfile.id,
            profileEmail: checkoutEmail,
          });
        } catch (err) {
          console.error("[payments/initialize] guest sync before paid", err);
        }
        const { data: alreadyEnrolled } = await admin
          .from("enrollments")
          .select("id")
          .eq("student_id", enrollStudentId)
          .eq("course_id", course.id)
          .maybeSingle();
        if (alreadyEnrolled) {
          return NextResponse.json({ enrolled: true, buyerEmail: checkoutEmail });
        }
      }
    }

    const reference = activeProvider === "bachs" ? generateBachsReference() : generateReference();
    const storeCheckoutDetails = !studentIdForEnrollment || !profile?.email;

    const providerDataBase: Record<string, string> = {
      ...attribution,
    };
    if (storeCheckoutDetails) {
      providerDataBase.checkout_email = checkoutEmail;
      providerDataBase.checkout_full_name = checkoutName;
    }

    const { error: txError } = await admin.from("transactions").insert({
      student_id: studentIdForEnrollment,
      course_id: course.id,
      amount: chargeAmount,
      // The routed currency is recorded on the row (NGN for Paystack,
      // USD for Bachs); fulfilment validates the verified payment against
      // exactly this amount + currency.
      currency: chargeCurrency,
      reference,
      status: "pending",
      provider: activeProvider,
      // Generic payload for both providers; Paystack also keeps paystack_data
      // during the transition (webhook/recovery/tracking readers still use it).
      ...(Object.keys(providerDataBase).length
        ? {
            provider_data: providerDataBase as Json,
            ...(activeProvider === "paystack"
              ? { paystack_data: providerDataBase as Json }
              : {}),
          }
        : {}),
    });

    if (txError) {
      if (txError.message.includes("does not exist")) {
        return jsonError(
          "Payments database is not set up. Run sql/transactions-student-checkout.sql in Supabase.",
          503,
        );
      }
      return jsonError(txError.message, 500);
    }
    // Payment recovery: record who tried to pay before sending them to Paystack.
    // Best-effort, never blocks checkout. Price and product come from the course row above.
    const checkoutPhone =
      typeof body.phone === "string" ? body.phone.replace(/[^\d+]/g, "").slice(0, 20) || null : null;
    // Payment recovery is Paystack-verified end to end; Bachs attempts are
    // not captured into it (a Bachs checkout must never trigger a Paystack
    // retry email). Bachs abandonment handling is the pending tx itself.
    if (activeProvider === "paystack") await captureCheckoutAttempt(admin, {
      reference,
      email: checkoutEmail,
      fullName: checkoutName,
      phone: checkoutPhone,
      studentId: studentIdForEnrollment,
      courseId: course.id,
      productTitle: course.title,
      amountKobo: chargeAmount,
    });

    const metadata: Record<string, string> = {
      course_id: course.id,
      currency: chargeCurrency,
      buyer_email: checkoutEmail,
      buyer_full_name: checkoutName,
      ...attribution,
    };
    if (studentIdForEnrollment) {
      metadata.student_id = studentIdForEnrollment;
    }

    let authorizationUrl: string;
    try {
      if (activeProvider === "bachs") {
        const session = await createBachsCheckoutSession({
          reference,
          customerName: checkoutName,
          customerEmail: checkoutEmail,
          amountMinor: chargeAmount,
          // Routing guarantees this branch is USD-only (priced from the
          // course's stored price_usd at exactly the recorded tx amount).
          currency: "USD",
          courseTitle: course.title,
          // The return handler reads ?reference= and confirms server-side;
          // the redirect itself is never treated as proof of payment.
          successUrl: `${siteUrl()}/course/${course.id}?payment=success&reference=${reference}`,
          cancelUrl: `${siteUrl()}/course/${course.id}`,
        });
        // Verification later re-reads this session id from Bachs, so it must
        // be persisted on the transaction before the buyer leaves.
        await admin
          .from("transactions")
          .update({
            provider_data: {
              ...providerDataBase,
              bachs_checkout_id: session.id,
            } as Json,
          })
          .eq("reference", reference);
        authorizationUrl = session.url;
      } else {
        const init = await initializeTransaction({
          email: checkoutEmail,
          amountMinor: chargeAmount,
          currency: "NGN",
          reference,
          callbackUrl: `${siteUrl()}/course/${course.id}?payment=success`,
          metadata,
          customerName: checkoutName,
        });
        authorizationUrl = init.authorization_url;
      }
    } catch (err) {
      await admin
        .from("transactions")
        .update({ status: "failed" })
        .eq("reference", reference)
        .eq("status", "pending");
      if (activeProvider === "bachs") {
        // Rate-limited owner alert (1/hour per reason): a broken USD
        // checkout must never fail silently again.
        await alertBachsOwner({
          kind: "checkout_failure",
          reason: "checkout_create_failed",
          reference,
          customerEmail: checkoutEmail,
          detail: err instanceof Error ? err.message : String(err),
        }).catch(() => {});
      }
      throw err;
    }

    const response = NextResponse.json({
      authorizationUrl,
      reference,
      provider: activeProvider,
    });
    response.cookies.set(
      CHECKOUT_REF_COOKIE,
      hashCheckoutBinding(reference, checkoutEmail),
      checkoutRefCookieOptions(),
    );
    return response;
  } catch (err) {
    secureLog("error", "payments/initialize", "initialize failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    return jsonError(
      err instanceof Error ? err.message : "Payment could not start. Please try again.",
      500,
    );
  }
}
