-- Telegram group visibility: platform fallback link + banner toggle on
-- platform_settings, and a per-student dismissal table for the one-time
-- post-first-lesson reminder. Per-course links already live on
-- courses.community_telegram_url and always win over the platform link.
-- Additive and idempotent. Rollback:
-- db/migrations/rollback/0066_telegram_visibility_down.sql

alter table public.platform_settings
  add column if not exists telegram_group_url text;

alter table public.platform_settings
  add column if not exists telegram_banners_enabled boolean not null default true;

create table if not exists public.student_prompt_dismissals (
  student_id uuid not null references public.profiles (id) on delete cascade,
  key text not null,
  dismissed_at timestamptz not null default now(),
  primary key (student_id, key)
);

alter table public.student_prompt_dismissals enable row level security;

drop policy if exists student_prompt_dismissals_own on public.student_prompt_dismissals;
create policy student_prompt_dismissals_own
  on public.student_prompt_dismissals for all to authenticated
  using (student_id = auth.uid())
  with check (student_id = auth.uid());
