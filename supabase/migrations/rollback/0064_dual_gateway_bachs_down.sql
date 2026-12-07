-- Rollback for 0064_dual_gateway_bachs.sql.
-- Note: the 'bachs' enum value cannot be removed from payment_provider in
-- PostgreSQL; leaving it is harmless if no transaction uses it. Refuse to
-- roll back the monitor columns while Bachs delivery records exist.

do $$
begin
  if exists (
    select 1 from public.purchase_email_deliveries where payment_provider = 'bachs'
  ) then
    raise exception 'Bachs purchase-email records exist; rollback would lose provider attribution.';
  end if;
  if exists (
    select 1 from public.transactions where provider = 'bachs'
  ) then
    raise exception 'Bachs transactions exist; do not roll back 0064.';
  end if;
end $$;

alter table public.purchase_email_deliveries
  drop constraint if exists purchase_email_deliveries_email_type_check;

alter table public.purchase_email_deliveries
  add constraint purchase_email_deliveries_email_type_check
  check (email_type in ('paystack_course_access', 'payment_receipt', 'course_completion_certificate'));

alter table public.purchase_email_deliveries
  drop constraint if exists purchase_email_deliveries_payment_provider_check;

alter table public.purchase_email_deliveries
  drop column if exists payment_provider;

alter table public.transactions
  drop column if exists provider_data;
