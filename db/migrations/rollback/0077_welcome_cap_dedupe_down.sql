-- Rollback for 0077_welcome_cap_dedupe.sql.
-- WARNING: restoring the 0073 trigger constraint fails while
-- welcome_day3_store / welcome_day6_offer rows exist; delete or
-- reclassify those rows first if a rollback is ever needed.
drop table if exists public.funnel_welcome_dismissals;
alter table public.funnel_settings drop column if exists promo_cap_day;
alter table public.funnel_settings drop column if exists promo_daily_cap;
drop index if exists public.funnel_email_log_sent_created_idx;
drop index if exists public.funnel_email_log_provider_message_idx;
alter table public.funnel_email_log drop column if exists provider_message_id;
alter table public.funnel_email_log
  drop constraint if exists funnel_email_log_status_check;
alter table public.funnel_email_log
  add constraint funnel_email_log_status_check
  check (status in ('sent', 'skipped'));
alter table public.funnel_email_log
  drop constraint if exists funnel_email_log_trigger_type_check;
alter table public.funnel_email_log
  add constraint funnel_email_log_trigger_type_check
  check (trigger_type in (
    'post_purchase_upsell', 'completion', 'comeback', 'comeback_offer',
    'launch', 'launch_reminder'
  ));
