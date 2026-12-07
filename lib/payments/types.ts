/**
 * Shared payment-provider types for the dual-gateway checkout.
 *
 * DigitalSkillX stores every transaction amount in MINOR units (kobo for
 * NGN, cents for USD) in `transactions.amount`, regardless of provider,
 * alongside the row's `currency`. Each provider adapter is responsible for
 * converting to/from its own API units at the boundary and for returning a
 * VerifiedPayment in minor units, so the shared fulfilment core
 * (lib/guest-checkout.ts) can apply one identical set of guards —
 * server-side verify, exact amount + currency match, course match,
 * idempotent claim — to every gateway.
 *
 * Gateway roles are fixed by currency: Paystack serves NGN transactions,
 * Bachs serves USD transactions (priced from the course's stored
 * `price_usd`, an independent price — never an NGN conversion).
 */

export type PaymentProviderId = "paystack" | "bachs";

export type VerifiedPaymentStatus = "success" | "failed" | "pending";

export type VerifiedPayment = {
  provider: PaymentProviderId;
  /** Our merchant reference (the transactions.reference the buyer started with). */
  reference: string;
  status: VerifiedPaymentStatus;
  /** Amount in MINOR units (kobo/cents), converted by the adapter. */
  amountMinor: number;
  currency: string;
  customerEmail: string | null;
  customerName: string | null;
  /** Provider-side object id (Paystack transaction id / Bachs payment or session id). */
  providerObjectId: string | null;
};
