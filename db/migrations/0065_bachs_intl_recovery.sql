-- Bachs international (USD) payment-link funnel: payment recovery gains
-- a provider dimension so checkout.expired checkouts can be recovered
-- through Bachs verification and the Bachs payment link, while every
-- existing Paystack (NGN) group/attempt keeps its exact behaviour.
-- Additive and idempotent. Existing rows take provider='paystack'.
-- Rollback: db/migrations/rollback/0065_bachs_intl_recovery_down.sql

alter table public.payment_recovery_groups
  add column if not exists provider text not null default 'paystack';

alter table public.payment_recovery_groups
  drop constraint if exists payment_recovery_groups_provider_check;
alter table public.payment_recovery_groups
  add constraint payment_recovery_groups_provider_check
  check (provider in ('paystack', 'bachs'));

alter table public.payment_recovery_attempts
  add column if not exists provider text not null default 'paystack';

alter table public.payment_recovery_attempts
  drop constraint if exists payment_recovery_attempts_provider_check;
alter table public.payment_recovery_attempts
  add constraint payment_recovery_attempts_provider_check
  check (provider in ('paystack', 'bachs'));

-- A recovered USD group records recovered_via='bachs' with the Bachs
-- checkout id as the verified reference (never an association match).
alter table public.payment_recovery_groups
  drop constraint if exists payment_recovery_groups_recovered_via_check;
alter table public.payment_recovery_groups
  add constraint payment_recovery_groups_recovered_via_check
  check (recovered_via in ('paystack', 'bank_transfer', 'bachs'));
