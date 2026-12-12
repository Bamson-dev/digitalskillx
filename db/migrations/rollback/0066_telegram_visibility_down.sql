-- Rollback for 0066_telegram_visibility.sql.
-- Dropping these columns/table only removes the Telegram banner toggle,
-- the platform fallback link, and reminder dismissals. Per-course links on
-- courses.community_telegram_url are untouched.
drop table if exists public.student_prompt_dismissals;
alter table public.platform_settings drop column if exists telegram_banners_enabled;
alter table public.platform_settings drop column if exists telegram_group_url;
