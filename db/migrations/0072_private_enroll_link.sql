-- Private enrolment link (owner directive 2026-12-23)
alter type public.enrollment_source add value if not exists 'Manual: private link';
create table if not exists public.private_enroll_log (
  id uuid primary key default gen_random_uuid(),
  action text not null check (action in ('grant','undo','resend')),
  email text not null,
  student_id uuid,
  course_ids jsonb not null default '[]'::jsonb,
  course_titles jsonb not null default '[]'::jsonb,
  newly_enrolled jsonb not null default '[]'::jsonb,
  already_enrolled jsonb not null default '[]'::jsonb,
  is_new_account boolean not null default false,
  ip text,
  user_agent text,
  created_at timestamptz not null default now()
);
alter table public.private_enroll_log enable row level security;
create index if not exists private_enroll_log_created_idx on public.private_enroll_log (created_at desc);
create table if not exists public.private_enroll_attempts (
  id uuid primary key default gen_random_uuid(),
  ip text not null,
  blocked_until timestamptz,
  alerted_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.private_enroll_attempts enable row level security;
create index if not exists private_enroll_attempts_ip_idx on public.private_enroll_attempts (ip, created_at desc);
create table if not exists public.private_enroll_password_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  student_id uuid not null,
  email text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.private_enroll_password_tokens enable row level security;
