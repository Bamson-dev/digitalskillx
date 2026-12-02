-- Rollback for 0062_purchase_email_recovery.sql
alter table public.purchase_email_deliveries
  drop column if exists recovered_to,
  drop column if exists recovered_at;
