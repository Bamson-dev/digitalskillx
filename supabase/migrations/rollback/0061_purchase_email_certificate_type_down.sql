-- Reverses 0061_purchase_email_certificate_type.sql.
-- Restores the original two-value email_type check from 0060. Any certificate
-- delivery rows recorded under 'course_completion_certificate' must be removed
-- first or this will fail on the check constraint — that is intentional.
alter table public.purchase_email_deliveries
  drop constraint if exists purchase_email_deliveries_email_type_check;

alter table public.purchase_email_deliveries
  add constraint purchase_email_deliveries_email_type_check
  check (email_type in ('paystack_course_access', 'payment_receipt'));
