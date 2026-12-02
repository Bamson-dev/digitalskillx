-- Alternative-email account recovery marker (final incident follow-up, 2026-12-02).
-- Additive only. When support verifies a buyer whose registered email cannot
-- receive mail (bounced/suppressed) and the buyer provides an alternative
-- address, the purchase email delivery record is stamped with the address the
-- access was recovered to and when. A non-null recovered_at enforces the
-- one-recovery-per-purchase rule in application code. Payment, enrolment and
-- certificate records are untouched by recovery.
-- Rollback: supabase/migrations/rollback/0062_purchase_email_recovery_down.sql

alter table public.purchase_email_deliveries
  add column if not exists recovered_to text,
  add column if not exists recovered_at timestamptz;
