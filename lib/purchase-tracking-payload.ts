/**
 * Pure helpers for the server-side Meta Purchase event. No secrets, no network,
 * no "server-only" import, so the payload shape can be tested offline.
 */
import { createHash } from "node:crypto";

export type MetaPurchaseProduct = {
  key: string;
  title: string;
  expectedAmountNgn: number;
  /**
   * Purchase value in MAJOR units of `currency` (e.g. 19.99 USD). When
   * set it wins over expectedAmountNgn, which remains the NGN catalog
   * field for the Nigerian funnel.
   */
  valueMajor?: number;
  currency: string;
  /** Pixel / dataset for this product. Falls back to the env default. */
  metaPixelId?: string;
  /** Page where the browser Purchase fires. Sent as event_source_url when set. */
  successRedirectUrl?: string;
};

export type MetaPurchaseContext = {
  reference: string;
  customerEmail: string;
  /** Customer phone from the Paystack payload, when Paystack returns one. */
  customerPhone?: string | null;
  /** Buyer name for Advanced Matching fn/ln hashes, when verified. */
  customerName?: string | null;
  /**
   * Apply Nigerian local-format rules to the phone. Default true (the
   * Paystack funnel); international (Bachs) purchases pass false so a
   * Ghanaian/Kenyan number is never force-prefixed with 234.
   */
  assumeNigerianPhone?: boolean;
  product: MetaPurchaseProduct;
  /** Customer IP from the verified Paystack transaction, when Paystack returns one. */
  clientIpAddress?: string | null;
  /** Customer browser user agent, only when a real browser request supplies one. */
  clientUserAgent?: string | null;
};

/** Graph API version for Conversions API calls. v26.0 is current, v24.0 and v25.0 are supported. */
export const META_GRAPH_API_VERSION = "v25.0";

export function metaCapiEventsUrl(pixelId: string): string {
  return `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(pixelId)}/events`;
}

/**
 * Meta test event codes look like TEST12345. Accept letters, digits, dash and underscore only,
 * so a malformed env value never reaches the request body.
 */
export function normalizeMetaTestEventCode(raw?: string | null): string | undefined {
  const code = raw?.trim();
  if (!code) return undefined;
  return /^[A-Za-z0-9_-]{1,64}$/.test(code) ? code : undefined;
}

/** Pixel-specific test code wins over the generic one. Both come from server env only. */
export function metaTestEventCodeEnvName(pixelId: string): string {
  return `META_TEST_EVENT_CODE_${pixelId.replace(/[^0-9A-Za-z]/g, "")}`;
}

/** Accepts IPv4 and IPv6 text. Anything else is dropped rather than sent. */
export function normalizeClientIp(raw?: string | null): string | undefined {
  const ip = raw?.trim();
  if (!ip || ip.length > 45) return undefined;
  return /^[0-9A-Fa-f:.]+$/.test(ip) ? ip : undefined;
}

/**
 * Browser and server must send the same event_id so Meta counts one Purchase.
 * The event_id is the Paystack transaction reference itself, exactly as the
 * browser thank-you page sends it.
 */
export function metaPurchaseEventId(reference: string): string {
  return reference;
}

export function sha256HexEmail(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/**
 * Meta wants phone numbers as digits only, country code included, then SHA-256
 * hashed. Paystack returns Nigerian numbers in mixed formats (+234…, 234…, 0…).
 * Normalise: strip non-digits and any international "00" prefix; a local
 * 0-leading 11-digit number or a bare 10-digit number gets the 234 country
 * code. Anything that does not end up 7–15 digits is dropped, never guessed.
 */
export function normalizePhoneDigits(
  raw?: string | null,
  opts?: { assumeNigerian?: boolean },
): string | undefined {
  if (!raw) return undefined;
  const assumeNigerian = opts?.assumeNigerian !== false;
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (assumeNigerian) {
    // Plausibly-Nigerian local formats only: 0-leading 11-digit, or a
    // bare 10-digit subscriber number. Numbers already carrying a
    // country code (234..., 233..., 254...) pass through untouched.
    if (digits.length === 11 && digits.startsWith("0")) digits = `234${digits.slice(1)}`;
    else if (digits.length === 10 && !digits.startsWith("0")) digits = `234${digits}`;
  } else if (digits.length === 11 && digits.startsWith("0")) {
    // 11-digit 0-leading is a Nigerian local format in every market we
    // sell to (GH/KE locals are 10 digits); still safe to normalise.
    digits = `234${digits.slice(1)}`;
  }
  // A remaining 0-leading number has no country code we can trust —
  // drop it rather than guess one.
  if (digits.startsWith("0")) return undefined;
  if (digits.length < 7 || digits.length > 15) return undefined;
  return digits;
}

export function sha256HexPhone(
  raw?: string | null,
  opts?: { assumeNigerian?: boolean },
): string | undefined {
  const digits = normalizePhoneDigits(raw, opts);
  if (!digits) return undefined;
  return createHash("sha256").update(digits).digest("hex");
}

/** Meta Advanced Matching name hash: SHA-256 of the trimmed, lowercased name part. */
export function sha256HexName(raw: string): string {
  return createHash("sha256").update(raw.trim().toLowerCase()).digest("hex");
}

export function resolveMetaPixelId(
  product: Pick<MetaPurchaseProduct, "metaPixelId">,
  envPixelId?: string | null,
): string | undefined {
  const own = product.metaPixelId?.trim();
  if (own) return own;
  const fallback = envPixelId?.trim();
  return fallback || undefined;
}

/**
 * Env name for a pixel-specific Conversions API token. Meta access tokens are
 * issued per dataset, so a product with its own pixel needs its own token.
 */
export function metaCapiTokenEnvName(pixelId: string): string {
  return `META_CAPI_TOKEN_${pixelId.replace(/[^0-9A-Za-z]/g, "")}`;
}

export function buildMetaPurchaseEvent(
  ctx: MetaPurchaseContext,
  nowSeconds: number,
  testEventCode?: string | null,
) {
  const userData: Record<string, unknown> = {
    em: [sha256HexEmail(ctx.customerEmail)],
  };
  const phoneHash = sha256HexPhone(ctx.customerPhone, {
    assumeNigerian: ctx.assumeNigerianPhone,
  });
  if (phoneHash) userData.ph = [phoneHash];
  const nameParts = (ctx.customerName ?? "").trim().split(/\s+/).filter(Boolean);
  if (nameParts.length > 0) {
    userData.fn = [sha256HexName(nameParts[0])];
    if (nameParts.length > 1) userData.ln = [sha256HexName(nameParts.slice(1).join(" "))];
  }
  // Meta wants IP and user agent in clear text, never hashed.
  const ip = normalizeClientIp(ctx.clientIpAddress);
  if (ip) userData.client_ip_address = ip;
  const ua = ctx.clientUserAgent?.trim();
  if (ua) userData.client_user_agent = ua.slice(0, 500);

  const event: Record<string, unknown> = {
    event_name: "Purchase",
    event_time: nowSeconds,
    event_id: metaPurchaseEventId(ctx.reference),
    action_source: "website",
    user_data: userData,
    custom_data: {
      value: ctx.product.valueMajor ?? ctx.product.expectedAmountNgn,
      currency: ctx.product.currency,
      content_name: ctx.product.title,
      content_ids: [ctx.product.key],
      content_type: "product",
    },
  };
  if (ctx.product.successRedirectUrl) {
    event.event_source_url = ctx.product.successRedirectUrl;
  }
  const body: { data: Record<string, unknown>[]; test_event_code?: string } = { data: [event] };
  const code = normalizeMetaTestEventCode(testEventCode);
  if (code) body.test_event_code = code;
  return body;
}
