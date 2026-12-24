-- Part B student sales funnel (owner brief 2026-12-24). Additive only.
-- Student pricing (40% off, launch 50% for 72h), offer map, post-payment
-- upsell/downsell, lesson/completion/store/bundle offers, funnel emails.
-- One-click saved-authorization charging defaults OFF.

create table if not exists public.funnel_settings (
  id text primary key default 'default',
  one_click_enabled boolean not null default false,
  installed_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.funnel_settings (id) values ('default')
on conflict (id) do nothing;
alter table public.funnel_settings enable row level security;

-- Launch window per paid product. Rows are created only for products first
-- published after the funnel was installed (or set by admin), so existing
-- products never get a retroactive launch discount.
create table if not exists public.funnel_product_launches (
  product_type text not null check (product_type in ('course', 'digital_product')),
  product_id uuid not null,
  launched_at timestamptz not null default now(),
  primary key (product_type, product_id)
);
alter table public.funnel_product_launches enable row level security;

-- Offer map: per paid source product, what to offer in each slot.
-- topic_tag is used by lesson offers ('' = default for the product).
create table if not exists public.funnel_offer_map (
  id uuid primary key default gen_random_uuid(),
  source_type text not null check (source_type in ('course', 'digital_product')),
  source_id uuid not null,
  slot text not null check (slot in ('bump', 'upsell', 'downsell', 'lesson', 'completion')),
  topic_tag text not null default '',
  target_type text not null check (target_type in ('course', 'digital_product')),
  target_id uuid not null,
  is_auto boolean not null default true,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_type, source_id, slot, topic_tag)
);
create index if not exists funnel_offer_map_source_idx
  on public.funnel_offer_map (source_type, source_id, slot);
alter table public.funnel_offer_map enable row level security;

-- Funnel analytics + revenue attribution. A 'purchased' row is written once
-- per transaction reference + surface + target at fulfilment time.
create table if not exists public.funnel_events (
  id uuid primary key default gen_random_uuid(),
  student_id uuid,
  email text,
  event_type text not null check (event_type in ('shown', 'clicked', 'declined', 'dismissed', 'purchased')),
  surface text not null check (surface in ('bump', 'upsell', 'downsell', 'lesson', 'completion', 'store', 'bundle', 'email', 'checkout')),
  source_type text,
  source_id uuid,
  target_type text,
  target_id uuid,
  target_title text,
  amount_ngn integer not null default 0,
  reference text,
  created_at timestamptz not null default now()
);
create index if not exists funnel_events_created_idx on public.funnel_events (created_at desc);
create index if not exists funnel_events_surface_idx on public.funnel_events (surface, event_type, created_at desc);
create unique index if not exists funnel_events_purchase_uidx
  on public.funnel_events (reference, surface, target_id)
  where event_type = 'purchased' and reference is not null;
alter table public.funnel_events enable row level security;

-- One post-payment sequence per base payment: upsell, then at most one
-- downsell on decline. Stage moves forward only.
create table if not exists public.funnel_upsell_sessions (
  id uuid primary key default gen_random_uuid(),
  base_reference text not null unique,
  student_id uuid,
  email text not null,
  full_name text,
  source_type text,
  source_id uuid,
  stage text not null default 'upsell' check (stage in ('upsell', 'downsell', 'done')),
  upsell_target_type text,
  upsell_target_id uuid,
  downsell_target_type text,
  downsell_target_id uuid,
  card_last4 text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.funnel_upsell_sessions enable row level security;

-- Paystack saved authorization for one-click upsells. Server-only table:
-- RLS on with no policies, so only the service role can read it. The
-- authorization code is never sent to the browser.
create table if not exists public.funnel_saved_authorizations (
  student_id uuid primary key,
  email text not null,
  authorization_code text not null,
  last4 text,
  reusable boolean not null default false,
  channel text,
  updated_at timestamptz not null default now()
);
alter table public.funnel_saved_authorizations enable row level security;

-- Lesson offer close button: stays closed per student + product offered.
create table if not exists public.funnel_lesson_dismissals (
  student_id uuid not null,
  target_type text not null,
  target_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (student_id, target_type, target_id)
);
alter table public.funnel_lesson_dismissals enable row level security;

-- Funnel sales email log. dedupe_key makes every trigger step send once.
create table if not exists public.funnel_email_log (
  id uuid primary key default gen_random_uuid(),
  student_id uuid,
  email text not null,
  trigger_type text not null check (trigger_type in ('post_purchase_upsell', 'completion', 'comeback', 'comeback_offer', 'launch', 'launch_reminder')),
  step integer not null default 1,
  target_type text,
  target_id uuid,
  dedupe_key text not null unique,
  status text not null default 'sent' check (status in ('sent', 'skipped')),
  created_at timestamptz not null default now()
);
create index if not exists funnel_email_log_student_idx
  on public.funnel_email_log (student_id, created_at desc);
alter table public.funnel_email_log enable row level security;

-- Stop-sales link: stops funnel promotions only. It does not unsubscribe
-- the student from access, recovery or agency email.
create table if not exists public.funnel_email_optouts (
  email text primary key,
  student_id uuid,
  created_at timestamptz not null default now()
);
alter table public.funnel_email_optouts enable row level security;
