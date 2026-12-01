-- Certificate email delivery tracking (certificate system repair, 2026-12-01).
-- Additive only: widens the purchase_email_deliveries email_type check so
-- course-completion certificate emails can use the same delivery-monitoring
-- layer as purchase emails. Certificate sends key their logical record by
-- transaction_reference = 'cert:<certificate_id>' (documented convention in
-- lib/purchase-email/engine.ts); no transaction row is created or referenced.
-- Rollback: supabase/migrations/rollback/0061_purchase_email_certificate_type_down.sql

alter table public.purchase_email_deliveries
  drop constraint if exists purchase_email_deliveries_email_type_check;

alter table public.purchase_email_deliveries
  add constraint purchase_email_deliveries_email_type_check
  check (email_type in ('paystack_course_access', 'payment_receipt', 'course_completion_certificate'));
