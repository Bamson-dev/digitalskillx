# Bachs international (USD) funnel

Payment links (created 2026-12-10, USD, adaptive pricing ON,
customer-pays-fee OFF) enrol buyers automatically via the Bachs webhook
(`https://www.digitalskillx.com/api/webhooks/bachs`, endpoint
"silver-harbor"):

| Product | Price | Bachs product | Link | Grants |
|---|---|---|---|---|
| AI Ads Automation Masterclass | $19.99 | prod_83bd1071676b4b2f9484 | pl_bf594131feb6 | Masterclass |
| Masterclass + Profit Kit bundle | $24.98 | prod_e6633803cfd246c8889c | pl_8aba9ed575a9 | Masterclass + Profit Kit |
| AI Ad Agency Program | $29.99 | prod_daba8de31a7e4ce0a3ac | pl_4308341caffa | Agency Program |

Catalog: `lib/payments/bachs-external-products.ts`. Identification is
fail-closed (exact product/link id, never amount alone). Money truth is
the verified checkout session's BASE amount/currency
(`GET /v1/checkout-sessions/{id}`), so adaptive-pricing collections in
GHS/KES/etc. verify against the USD price. Transaction reference = the
Bachs checkout id (`chk_...`); Meta CAPI `event_id` is the same value
(server-side only, pixel 1043090941844015, value 19.99/24.98/29.99 USD).

## Held payments — where to look

Any paid event that cannot be confidently identified/verified
(unknown/conflicting product, amount/currency mismatch, suspected unit
mismatch at exactly 100x or 1/100x, missing email, course missing,
verification unavailable) is **held**, never dropped and never enrolled
on a guess:

- A `pending` row in `transactions` (provider `bachs`, reference =
  checkout id) with `provider_data.fulfillment_status =
  'attribution_required'` (or `awaiting_course_publish`),
  `provider_data.held_reason` (reason code), the **full raw webhook
  payload** (`provider_data.raw_event`) and the **verification
  response** (`provider_data.verification`).
- It counts in **Admin → Purchase Emails → held payments**, and the
  purchase-email reconciliation cycle retries fulfilment automatically
  (re-verifying against Bachs each time). A held buyer can be diagnosed
  and completed manually from the held record alone.
- Held payments enrol nobody and fire no Purchase event.

## checkout.expired → USD recovery

Expired link checkouts register a USD payment-recovery group
(provider `bachs`, retry target = the Bachs payment link), verified
only via Bachs, suppressed if the buyer already owns the course.

**Sending is gated OFF** (`BACHS_RECOVERY_SENDING_ENABLED`, default
off): the USD letters in `lib/payment-recovery/templates-usd.ts` are
**DRAFT pending owner copy approval**. Ingestion, verification,
suppression and scheduling run while the gate is off; no USD recovery
email sends. The Nigerian sequence is unaffected.

After deploying this code, subscribe `checkout.expired` on the
silver-harbor endpoint in the Bachs dashboard (separate step).

## Native USD checkout

Corridors are `payment_method_types`: `USD_CARD` + `MOMO_GHS`,
`MOMO_KES`, `MOMO_TZS`, `MOMO_UGX`, `MOMO_XAF`, `MOMO_XOF`, `MOMO_RWF`,
`MOMO_MWK`, `MOMO_ZMW` (docs.bachs.io), overridable via
`BACHS_PAYMENT_METHOD_TYPES`.

## Sandbox

Bachs documents a sandbox API at `https://sandbox-api.bachs.io`
(set `BACHS_API_BASE_URL` + sandbox keys). No test payment has been
made against production; the first real payload will come from the
first real customer, with the held-event design as the safety net.
Offline proof: `npm run test:bachs` (signed documented-shape payloads
driven through the webhook handler with a stubbed Bachs API).
