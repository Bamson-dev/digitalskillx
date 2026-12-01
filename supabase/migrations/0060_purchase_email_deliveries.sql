-- Purchase email delivery monitoring (2026-12-01 incident follow-up).
-- Additive only. One logical delivery record per (transaction reference, email
-- type) so a purchase email's full lifecycle — submission, Resend acceptance,
-- provider delivery events, retries — is tracked instead of only recording
-- that the send function was called. public.transactions stays the payment
-- record of truth; nothing here changes payment or enrolment semantics.
-- Rollback: supabase/migrations/rollback/0060_purchase_email_deliveries_down.sql

create table if not exists public.purchase_email_deliveries (
  id uuid primary key default gen_random_uuid(),
  transaction_reference text not null,
  email_type text not null check (email_type in ('paystack_course_access', 'payment_receipt')),
  recipient text not null,
  course_id uuid references public.courses (id) on delete set null,
  student_id uuid references public.profiles (id) on delete set null,
  -- pending: created, not yet submitted (or a send claim is in flight)
  -- accepted: Resend accepted the send; delivery NOT yet confirmed
  -- delivered: provider confirmed delivery (webhook event or provider API read)
  -- delayed: provider reports delivery is delayed; still monitoring, no resend
  -- bounced: provider reports permanent/temporary delivery failure
  -- suppressed: provider will not deliver to this recipient
  -- failed: the application could not submit the email (retryable)
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'delivered', 'delayed', 'bounced', 'suppressed', 'failed')),
  provider_message_id text,
  attempt_count integer not null default 0,
  last_error text,
  last_attempt_at timestamptz,
  next_retry_at timestamptz,
  delivered_at timestamptz,
  flagged_for_intervention boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint purchase_email_deliveries_reference_type_key unique (transaction_reference, email_type)
);

-- A Resend message id belongs to at most one logical delivery record.
create unique index if not exists purchase_email_deliveries_message_id_key
  on public.purchase_email_deliveries (provider_message_id)
  where provider_message_id is not null;

create index if not exists purchase_email_deliveries_status_retry_idx
  on public.purchase_email_deliveries (status, next_retry_at);
create index if not exists purchase_email_deliveries_recipient_idx
  on public.purchase_email_deliveries (recipient);
create index if not exists purchase_email_deliveries_student_idx
  on public.purchase_email_deliveries (student_id);

-- Full send-attempt history for each logical delivery record. Retries append
-- rows here; the logical record above is never duplicated.
create table if not exists public.purchase_email_attempts (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.purchase_email_deliveries (id) on delete cascade,
  attempt_no integer not null,
  outcome text not null check (outcome in ('accepted', 'failed', 'skipped')),
  provider_message_id text,
  error text,
  created_at timestamptz not null default now(),
  constraint purchase_email_attempts_delivery_attempt_key unique (delivery_id, attempt_no)
);

create index if not exists purchase_email_attempts_delivery_idx
  on public.purchase_email_attempts (delivery_id, created_at);

-- Admin-only access. The app uses the service role for jobs and webhooks.
do $$
declare t text;
begin
  foreach t in array array['purchase_email_deliveries', 'purchase_email_attempts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated
         using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = ''admin''))
         with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = ''admin''))',
      t || '_admin_all', t);
  end loop;
end $$;
