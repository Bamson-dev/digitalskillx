-- Unmatched successful Paystack payments: one row per verified payment the
-- external catalog could not map to a course, plus alert-only payments
-- (Done-For-You Business) that must never enrol. Recorded in the same run
-- that finds them, owner-alerted, and retried on later runs until resolved.
-- Additive. Rollback in rollback/.
create table if not exists public.unmatched_paystack_payments (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  -- 'unmatched' waits for a catalog match/operator attribution;
  -- 'no_enrolment' is a known alert-only sale for manual fulfilment;
  -- 'resolved' was later matched and fulfilled (or handled by the owner).
  status text not null default 'unmatched'
    check (status in ('unmatched', 'no_enrolment', 'resolved')),
  reason text not null,
  product_key text,
  candidate_product_keys text[] not null default '{}',
  named_product_keys text[] not null default '{}',
  amount_kobo bigint not null check (amount_kobo > 0),
  currency text not null default 'NGN',
  customer_email text,
  page_slug text,
  page_name text,
  paid_at timestamptz,
  retry_count integer not null default 0,
  last_retry_at timestamptz,
  owner_alerted_at timestamptz,
  alert_count integer not null default 0,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists unmatched_paystack_payments_open_idx
  on public.unmatched_paystack_payments (status, created_at)
  where status <> 'resolved';
alter table public.unmatched_paystack_payments enable row level security;
