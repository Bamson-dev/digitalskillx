-- Log in as student audit log (2026-12-21)
create table if not exists public.admin_impersonation_log (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null,
  student_id uuid not null,
  action text not null,
  created_at timestamptz not null default now()
);
alter table public.admin_impersonation_log enable row level security;
create index if not exists admin_impersonation_log_created_idx
  on public.admin_impersonation_log (created_at desc);
