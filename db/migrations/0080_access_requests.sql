-- Buyer access requests approved by the owner from Telegram.
-- Buyers who paid on Nestuge fill /get-access; the owner approves or rejects
-- from a private Telegram bot (or /admin/access-requests). Additive.
-- Both tables are service-role only: RLS on, no policies.
create table if not exists public.access_requests (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  email text not null,
  product_keys jsonb not null,
  -- sorted product keys joined with "+", used for the one-open-request rule
  products_key text not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'approved', 'rejected')),
  decided_via text check (decided_via in ('telegram', 'admin')),
  decided_at timestamptz,
  processing_at timestamptz,
  result_note text,
  last_error text,
  notified_at timestamptz,
  telegram_messages jsonb not null default '[]'::jsonb,
  reminder_count integer not null default 0,
  last_reminded_at timestamptz,
  ip text,
  created_at timestamptz not null default now()
);
create unique index if not exists access_requests_one_open_idx
  on public.access_requests (email, products_key)
  where status in ('pending', 'processing');
create index if not exists access_requests_status_idx
  on public.access_requests (status, created_at desc);
alter table public.access_requests enable row level security;

create table if not exists public.access_bot_config (
  id text primary key default 'default' check (id = 'default'),
  bot_token text,
  bot_username text,
  webhook_secret text,
  owner_chat_id text,
  link_code_hash text,
  link_code_expires_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.access_bot_config enable row level security;
insert into public.access_bot_config (id) values ('default') on conflict (id) do nothing;
