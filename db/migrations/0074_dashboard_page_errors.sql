-- Student dashboard/lesson section errors for alerting + 07:00 report.
-- Additive. Rollback: db/migrations/rollback/0074_dashboard_page_errors_down.sql
create table if not exists public.dashboard_page_errors (
  id uuid primary key default gen_random_uuid(),
  student_id uuid references public.profiles (id) on delete set null,
  page text not null,
  section text not null,
  message text,
  alerted_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists dashboard_page_errors_created_idx
  on public.dashboard_page_errors (created_at desc);
alter table public.dashboard_page_errors enable row level security;
