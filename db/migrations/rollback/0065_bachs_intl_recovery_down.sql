-- Rollback for 0065_bachs_intl_recovery.sql.
-- WARNING: dropping the provider columns loses the Bachs/Paystack
-- distinction on recovery groups/attempts, and any group with
-- recovered_via='bachs' must be corrected before the narrower check
-- constraint can be restored. Only run with the Bachs funnel disabled.

alter table public.payment_recovery_groups
  drop constraint if exists payment_recovery_groups_recovered_via_check;
alter table public.payment_recovery_groups
  add constraint payment_recovery_groups_recovered_via_check
  check (recovered_via in ('paystack', 'bank_transfer'));

alter table public.payment_recovery_attempts
  drop constraint if exists payment_recovery_attempts_provider_check;
alter table public.payment_recovery_attempts
  drop column if exists provider;

alter table public.payment_recovery_groups
  drop constraint if exists payment_recovery_groups_provider_check;
alter table public.payment_recovery_groups
  drop column if exists provider;
