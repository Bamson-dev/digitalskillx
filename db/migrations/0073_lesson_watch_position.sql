-- Resume position for the student video player (cross-device).
-- Additive and idempotent: existing progress rows keep position 0, and the
-- app degrades to watch_percentage-only saves if this has not run yet.
alter table public.lesson_progress
  add column if not exists position_seconds integer not null default 0
  check (position_seconds >= 0);
