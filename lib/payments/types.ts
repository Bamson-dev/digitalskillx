/**
 * Shared payment-provider types for the dual-gateway checkout.
 *
 * DigitalSkillX stores every transaction amount in MINOR units (kobo for
 * NGN) in `transactions.amount`, regardless of provider. Each provider
 * adapter is responsible for converting to/from its own API units at the
 * boundary and for returning a VerifiedPayment in minor units, so the shared
 * fulfilment core (lib/guest-checkout.ts) can apply one identical set of
 * guards — server-side verify, exact amount + currency match, course match,
 * idempotent claim — to every gateway.
 */

export type PaymentProviderId = "paystack" | "bachs";

export type VerifiedPaymentStatus = "success" | "failed" | "pending";

export type VerifiedPayment = {
  provider: PaymentProviderId;
  /** Our merchant reference (the transactions.reference the buyer started with). */
  reference: string;
  status: VerifiedPaymentStatus;
  /** Amount in MINOR units (kobo), converted by the adapter. */
  amountMinor: number;
  currency: string;
  customerEmail: string | null;
  customerName: string | null;
  /** Provider-side object id (Paystack transaction id / Bachs payment or session id). */
  providerObjectId: string | null;
};
