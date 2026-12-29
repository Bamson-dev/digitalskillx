/**
 * Public, read-only purchase status for the post-payment page.
 *
 * Success is reported only when the database shows a payment that the server
 * already verified (transactions.status = "success") AND an enrolment exists.
 * A browser redirect, a query string or a missing record never produces "paid".
 *
 * Nothing personal is returned in raw form: no email address, no student ID,
 * no payment details beyond the catalog price of the product. The single
 * exception is `userData` on a verified paid Masterclass purchase: SHA-256
 * hashes of the buyer's identifiers for Meta Advanced Matching, which reveal
 * nothing on their own.
 */
import {
  AI_ADS_AUTOMATION_MASTERCLASS_PRODUCT,
  amountAndCurrencyMatchProduct,
  configuredExternalCourseId,
  readExternalPaystackData,
  resolveExternalProductByKey,
  type PaystackExternalProduct,
} from "./paystack-external-products";
import {
  sha256HexEmail,
  sha256HexName,
  sha256HexPhone,
} from "./purchase-tracking-payload";

export type PurchaseStatusTransaction = {
  status: string | null;
  course_id: string | null;
  /** Recorded charge amount in kobo and its currency, when the row carries them. */
  amount?: number | null;
  currency?: string | null;
  paystack_data: unknown;
};

/** Buyer account fields the route may supply for Advanced Matching hashes. */
export type PurchaseStatusProfile = {
  email?: string | null;
  full_name?: string | null;
};

export type PurchaseFulfillment =
  | "none"
  | "payment_received"
  | "payment_verified"
  | "enrolled"
  | "email_sent"
  | "email_failed"
  | "fulfillment_failed"
  | "awaiting_course_publish"
  | "attribution_required"
  | "unmatched"
  | "no_enrolment";

export type PurchaseStatusResponse = {
  /** paid: verified and enrolled. pending: not confirmed yet. failed: Paystack reported failure. */
  status: "paid" | "pending" | "failed";
  fulfillment: PurchaseFulfillment;
  enrolled: boolean;
  emailSent: boolean;
  /** Present only when status is "paid". Values come from the server catalog. */
  product?: {
    key: string;
    title: string;
    valueNgn: number;
    currency: string;
    courseUrl: string;
  };
  /**
   * Present only for a verified paid AI Ads Automation Masterclass purchase
   * whose recorded amount matches the catalog price. SHA-256 hashes only —
   * never raw personal data — so the thank-you page can pass them to the
   * Meta Pixel as Advanced Matching user data.
   */
  userData?: PurchaseStatusUserData;
};

export type PurchaseStatusUserData = {
  /** SHA-256 of the buyer's email (trimmed, lowercased). */
  em: string;
  /** SHA-256 of the buyer's phone (digits only, 234-prefixed) when on record. */
  ph?: string;
  /** SHA-256 of the buyer's first name (trimmed, lowercased) when on record. */
  fn?: string;
  /** SHA-256 of the buyer's last name (trimmed, lowercased) when on record. */
  ln?: string;
};

const REFERENCE_PATTERN = /^[A-Za-z0-9_.\-]{4,100}$/;

export function isValidPurchaseReference(reference: unknown): reference is string {
  return typeof reference === "string" && REFERENCE_PATTERN.test(reference);
}

const PENDING: PurchaseStatusResponse = {
  status: "pending",
  fulfillment: "none",
  enrolled: false,
  emailSent: false,
};

type StoredCustomer = {
  email?: unknown;
  phone?: unknown;
  first_name?: unknown;
  last_name?: unknown;
};

/** Raw customer object stored on some transaction payloads, when present. */
function storedCustomer(paystackData: unknown): StoredCustomer | null {
  if (!paystackData || typeof paystackData !== "object" || Array.isArray(paystackData)) return null;
  const customer = (paystackData as Record<string, unknown>).customer;
  if (!customer || typeof customer !== "object" || Array.isArray(customer)) return null;
  return customer as StoredCustomer;
}

function stringField(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Hashed buyer identifiers for Meta Advanced Matching on the browser Purchase
 * event. Emitted only for a verified paid AI Ads Automation Masterclass
 * purchase whose recorded amount matches the catalog price exactly — the same
 * reference + status + amount discipline the server-side tracking uses. Raw
 * values are never returned; every field is a SHA-256 hex digest.
 */
function buildAdvancedMatchingUserData(input: {
  transaction: PurchaseStatusTransaction;
  product: PaystackExternalProduct;
  profile: PurchaseStatusProfile | null;
}): PurchaseStatusUserData | undefined {
  const { transaction, product, profile } = input;
  if (product.key !== AI_ADS_AUTOMATION_MASTERCLASS_PRODUCT.key) return undefined;
  if (transaction.course_id !== configuredExternalCourseId(product)) return undefined;
  if (
    !amountAndCurrencyMatchProduct(
      transaction.amount ?? undefined,
      transaction.currency ?? undefined,
      product,
    )
  ) {
    return undefined;
  }

  const external = readExternalPaystackData(transaction.paystack_data);
  const customer = storedCustomer(transaction.paystack_data);
  const email =
    external?.customer_email?.trim().toLowerCase() ||
    stringField(customer?.email)?.toLowerCase() ||
    profile?.email?.trim().toLowerCase() ||
    "";
  if (!email) return undefined;

  const userData: PurchaseStatusUserData = { em: sha256HexEmail(email) };

  const phoneHash = sha256HexPhone(stringField(customer?.phone));
  if (phoneHash) userData.ph = phoneHash;

  const storedName = [stringField(customer?.first_name), stringField(customer?.last_name)]
    .filter((part): part is string => Boolean(part))
    .join(" ");
  const fullName = profile?.full_name?.trim() || storedName;
  const tokens = fullName.split(/\s+/).filter(Boolean);
  if (tokens.length > 0) {
    userData.fn = sha256HexName(tokens[0]);
    if (tokens.length > 1) userData.ln = sha256HexName(tokens[tokens.length - 1]);
  }

  return userData;
}

export function computePurchaseStatus(input: {
  transaction: PurchaseStatusTransaction | null;
  enrolled: boolean;
  siteBaseUrl: string;
  profile?: PurchaseStatusProfile | null;
}): PurchaseStatusResponse {
  const { transaction, enrolled } = input;
  if (!transaction) return { ...PENDING };

  // Only products in the external catalog are reported. Anything else looks like "not found".
  const external = readExternalPaystackData(transaction.paystack_data);
  const product = external ? resolveExternalProductByKey(external.product_key) : null;
  if (!external || !product) return { ...PENDING };

  const emailSent = Boolean(external.access_email_sent_at);
  const fulfillment = external.fulfillment_status as PurchaseFulfillment;

  if (transaction.status === "failed") {
    return { status: "failed", fulfillment, enrolled: false, emailSent: false };
  }

  if (transaction.status === "success" && enrolled && transaction.course_id) {
    const base = input.siteBaseUrl.replace(/\/$/, "");
    const response: PurchaseStatusResponse = {
      status: "paid",
      fulfillment,
      enrolled: true,
      emailSent,
      product: {
        key: product.key,
        title: product.title,
        valueNgn: product.expectedAmountNgn,
        currency: product.currency,
        courseUrl: `${base}/courses/${transaction.course_id}`,
      },
    };
    const userData = buildAdvancedMatchingUserData({
      transaction,
      product,
      profile: input.profile ?? null,
    });
    if (userData) response.userData = userData;
    return response;
  }

  return { status: "pending", fulfillment, enrolled, emailSent };
}
