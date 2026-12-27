-- Welcome Day3/Day6 dedupe, true daily promo cap, server-side welcome
-- card dismissal (audit fix, 2026-12-27). Additive only.
--
-- 1. funnel_email_log rejected trigger_type welcome_day3_store /
--    welcome_day6_offer (not in the 0073 check constraint), so the
--    dedupe row never landed and welcome emails resent every 6h run.
--    Extend the constraint to every trigger the engine emits, and the
--    status constraint with the bounce/complaint outcomes recorded
--    from the Resend webhook.
-- 2. provider_message_id lets the Resend webhook match a funnel promo
--    bounce/complaint back to its log row (the bounce/complaint feed
--    the daily-cap ramp reads).
-- 3. funnel_settings carries the promo daily cap state so the cap is
--    per Lagos day across all 6-hourly runs, ramped +50%/day only on
--    healthy bounce/complaint rates, otherwise held at 300.
-- 4. funnel_welcome_dismissals replaces localStorage for the welcome
--    card "Not now" (7 days, per student, server-side).

alter table public.funnel_email_log
  drop constraint if exists funnel_email_log_trigger_type_check;
alter table public.funnel_email_log
  add constraint funnel_email_log_trigger_type_check
  check (trigger_type in (
    'post_purchase_upsell', 'completion', 'comeback', 'comeback_offer',
    'launch', 'launch_reminder', 'welcome_day3_store', 'welcome_day6_offer'
  ));

alter table public.funnel_email_log
  drop constraint if exists funnel_email_log_status_check;
alter table public.funnel_email_log
  add constraint funnel_email_log_status_check
  check (status in ('sent', 'skipped', 'bounced', 'complained'));

alter table public.funnel_email_log
  add column if not exists provider_message_id text;
create index if not exists funnel_email_log_provider_message_idx
  on public.funnel_email_log (provider_message_id)
  where provider_message_id is not null;
create index if not exists funnel_email_log_sent_created_idx
  on public.funnel_email_log (created_at desc)
  where status in ('sent', 'bounced', 'complained');

alter table public.funnel_settings
  add column if not exists promo_daily_cap integer not null default 300
    check (promo_daily_cap >= 0);
alter table public.funnel_settings
  add column if not exists promo_cap_day date;

create table if not exists public.funnel_welcome_dismissals (
  student_id uuid primary key,
  hide_until timestamptz not null,
  updated_at timestamptz not null default now()
);
alter table public.funnel_welcome_dismissals enable row level security;
