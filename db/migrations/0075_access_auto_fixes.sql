-- Self-healing access fixes: one row per buyer auto-enrolled by the
-- 15-minute Paystack check. Additive. Rollback in rollback/.
create table if not exists public.access_auto_fixes (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  product_key text,
  course_id uuid,
  student_id uuid,
  buyer_email_masked text,
  source text not null default 'paystack_backfill',
  owner_notified_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists access_auto_fixes_created_idx
  on public.access_auto_fixes (created_at desc);
alter table public.access_auto_fixes enable row level security;
