-- Real prices + clean titles (owner brief 2026-12-27).
-- Profit Kit sells ₦4,999 for everyone. Agency public ₦29,999
-- (live page selling price), Vault ₦9,999, Masterclass ₦14,999.
update public.courses set price_ngn = 4999
  where id = 'cfc7540d-abe2-4025-aed5-7b8df65942e0' or title ilike '%profit kit%';
update public.courses set price_ngn = 9999
  where id = 'dd37c19c-2f01-4be2-b7bb-5723b6188cc7';
update public.courses set price_ngn = 14999
  where id = '4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb';
update public.courses set price_ngn = 29999
  where id = '928bbf3f-0e5e-40eb-a1a6-942e6e7b84ea';

create table if not exists public.title_cleanup_log (
  id uuid primary key default gen_random_uuid(),
  table_name text not null,
  row_id uuid not null,
  before_title text not null,
  after_title text not null,
  created_at timestamptz not null default now(),
  unique (table_name, row_id, before_title)
);
alter table public.title_cleanup_log enable row level security;

create or replace function public.clean_course_title(t text) returns text
language plpgsql immutable as $$
declare
  s text := trim(regexp_replace(coalesce(t,''), '\s+', ' ', 'g'));
  w text; out_words text[] := '{}'; i int := 0;
begin
  -- Known typo fixes, meaning kept.
  s := regexp_replace(s, '9 BONUSES TO SKY ?ROCKET YUR SALES LIKE TORNANDO', '9 Bonuses to Multiply Your Sales', 'i');
  s := regexp_replace(s, '\yRUn\y', 'Run', 'g');
  s := regexp_replace(s, '\yWIthout\y', 'Without', 'g');
  s := regexp_replace(s, '\yYUR\y', 'Your', 'g');
  s := regexp_replace(s, '\yTORNANDO\y', 'Tornado', 'g');
  s := regexp_replace(s, '\ySKY ?ROCKET\y', 'Skyrocket', 'gi');
  s := regexp_replace(s, 'INTRODUCTION TO AI AD MASTERCLASS', 'Introduction to the AI Ads Masterclass', 'i');
  -- Only sentence-case titles that shout or have broken capitals.
  if s !~ '[A-Z]{3,}' and s !~ '[a-z][A-Z]' then return s; end if;
  foreach w in array string_to_array(s, ' ') loop
    i := i + 1;
    if upper(w) in ('AI','USSD','PDF','SEO','FAQ','FAQs','URL','API','DM','NGN','USD') then
      out_words := out_words || upper(w);
    elsif w ~* '^(whatsapp|facebook|instagram|youtube|tiktok|meta|paystack|digitalskillx)$' then
      out_words := out_words || initcap(lower(w));
      if lower(w) = 'whatsapp' then out_words[i] := 'WhatsApp'; end if;
      if lower(w) = 'youtube' then out_words[i] := 'YouTube'; end if;
      if lower(w) = 'tiktok' then out_words[i] := 'TikTok'; end if;
      if lower(w) = 'digitalskillx' then out_words[i] := 'DigitalSkillX'; end if;
    elsif i > 1 and lower(w) in ('to','the','a','an','and','or','for','with','without','in','on','of','your','you') then
      out_words := out_words || lower(w);
    elsif w ~ '^[0-9]+[+%]?$' then
      out_words := out_words || w;
    else
      out_words := out_words || initcap(lower(w));
    end if;
  end loop;
  return array_to_string(out_words, ' ');
end $$;

do $$
declare tbl text;
begin
  foreach tbl in array array['courses','modules','lessons'] loop
    execute format(
      'insert into public.title_cleanup_log (table_name,row_id,before_title,after_title)
       select %L, id, title, public.clean_course_title(title) from public.%I
       where title is not null and public.clean_course_title(title) <> title
       on conflict do nothing', tbl, tbl);
    execute format(
      'update public.%I set title = public.clean_course_title(title)
       where title is not null and public.clean_course_title(title) <> title', tbl);
  end loop;
end $$;
