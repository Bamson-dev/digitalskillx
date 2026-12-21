-- Recovery health heartbeat + alarm state (owner directive 2026-12-21).
create table if not exists public.payment_recovery_health (
  id integer primary key check (id = 1),
  last_checked_at timestamptz,
  last_sent_at timestamptz,
  due_since timestamptz,
  error_since timestamptz,
  last_error text,
  last_alarm_at timestamptz,
  last_cycle jsonb,
  updated_at timestamptz not null default now()
);
alter table public.payment_recovery_health enable row level security;
