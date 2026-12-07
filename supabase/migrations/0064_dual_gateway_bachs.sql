-- Dual payment gateway: Bachs as a second provider alongside Paystack.
-- Additive only. No existing rows are rewritten except the provider_data
-- backfill (a copy of paystack_data), and no payment/enrolment semantics
-- change for Paystack. Course enrollment_type values are NOT touched here —
-- opening a paid course is a separate, per-course admin data step.
-- Rollback: supabase/migrations/rollback/0064_dual_gateway_bachs_down.sql

-- 1. Bachs becomes a valid transactions.provider value.
alter type public.payment_provider add value if not exists 'bachs';

-- 2. Generic provider payload column. New checkouts (both providers) write
--    provider_data; Paystack additionally keeps writing paystack_data during
--    the transition because the webhook, recovery, tracking and monitor
--    readers still use it. Existing rows are backfilled with a copy.
alter table public.transactions
  add column if not exists provider_data jsonb;

update public.transactions
set provider_data = paystack_data
where provider_data is null
  and paystack_data is not null;

-- 3. Purchase-email monitor becomes provider-aware. The payment provider is
--    stamped from the transaction at delivery-record creation time so the
--    admin monitor can show Paystack vs Bachs per purchase. Delivery truth
--    is unchanged: "delivered" still requires Resend confirmation.
alter table public.purchase_email_deliveries
  add column if not exists payment_provider text not null default 'paystack';

alter table public.purchase_email_deliveries
  drop constraint if exists purchase_email_deliveries_payment_provider_check;

alter table public.purchase_email_deliveries
  add constraint purchase_email_deliveries_payment_provider_check
  check (payment_provider in ('paystack', 'bachs'));

-- Bachs course-access emails get their own logical email type so monitor
-- actions that are Paystack-specific never fire for a Bachs purchase.
alter table public.purchase_email_deliveries
  drop constraint if exists purchase_email_deliveries_email_type_check;

alter table public.purchase_email_deliveries
  add constraint purchase_email_deliveries_email_type_check
  check (email_type in (
    'paystack_course_access',
    'bachs_course_access',
    'payment_receipt',
    'course_completion_certificate'
  ));
