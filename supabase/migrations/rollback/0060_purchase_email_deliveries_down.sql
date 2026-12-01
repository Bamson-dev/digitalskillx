-- Reverses 0060_purchase_email_deliveries.sql. Drops only the monitoring tables.
-- public.transactions and every payment/enrolment record stay untouched.
drop table if exists public.purchase_email_attempts;
drop table if exists public.purchase_email_deliveries;
