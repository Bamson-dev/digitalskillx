-- 0079: courses.price_usd integer -> numeric(10,2) so dollar prices
-- with cents (4.99, 7.49) save exactly as typed in admin.
-- Owner brief 2027-01-02: Simple Ads That Bring Buyers must show
-- $4.99 in dollars and stay ₦5,000; every other course keeps the
-- dollar price it displays today.
--
-- Backup first: snapshot every course price row before the type change.
-- (Daily 03:15 full backups also run on the host.)
create table if not exists public.courses_price_backup_20270102 as
  select id, title, price_ngn, price_usd, visibility, now() as backed_up_at
  from public.courses;

alter table public.courses
  alter column price_usd type numeric(10,2) using price_usd::numeric(10,2);

-- Stored values become the exact displayed .99 prices (previously the
-- display derived them from the naira table over whole-dollar storage).
update public.courses set price_usd = 9.99
  where title = 'Done-For-You Sales Vault';
update public.courses set price_usd = 29.99
  where title = 'AI Ad Agency Program';
update public.courses set price_usd = 4.99
  where title = 'AI Ads Profit Kit';
update public.courses set price_usd = 19.99
  where title = 'AI Ads Automation Masterclass';
update public.courses set price_usd = 49.99
  where title = 'Build Software & Mobile Apps With AI';
update public.courses set price_usd = 24.99
  where title = 'How To Create A Realistic AI Video';
update public.courses set price_usd = 24.99
  where title = 'How To Get People To Pay For Your Product Using Facebook/Instagram Ads';
update public.courses set price_usd = 19.99
  where title = 'Facebook Ad Mastery For Affiliate Marketer';
update public.courses set price_usd = 0
  where title = 'How To Target Buyers With Money Using Facebook Ads';
update public.courses set price_usd = 4.99
  where id = '84f1bf64-209e-4b1a-adca-8fa40dd3a053';
