-- Thirty-email Nigerian recovery sequence (owner directive 2026-12-21):
-- allow the new message step names (Emails 15-30) and resume groups that
-- had completed the old 14-email sequence so they carry on into the new
-- emails from where they stopped. Nobody is re-sent an email: message
-- rows are unique per (group, step), and the next due time is never on
-- the same Lagos day as the last email sent.
-- Idempotent. Keeps every legacy value so old rows stay valid.
alter table public.payment_recovery_messages
  drop constraint if exists payment_recovery_messages_step_check;
alter table public.payment_recovery_messages
  add constraint payment_recovery_messages_step_check
  check (step in (
    'initial','followup_3h','help_12h','reminder_24h','reminder_48h',
    'reminder_72h','reminder_96h','reminder_120h','reminder_144h',
    'reminder_168h','reminder_192h','reminder_216h','reminder_240h',
    'reminder_264h','reminder_288h','reminder_312h','reminder_336h',
    'reminder_360h','reminder_384h','reminder_408h','reminder_432h',
    'reminder_456h','reminder_480h','reminder_504h','reminder_528h',
    'reminder_552h','reminder_576h','reminder_600h','reminder_624h',
    'reminder_648h','final_288h','final_120h','final_48h','manual'
  ));

-- Resume course/bundle groups that finished (or were stopped in) the
-- 14-email sequence: they continue with the next email in the 30-email
-- sequence. Vault/Agency amounts stay Email-1-only and are not resumed.
update public.payment_recovery_groups
set recovery_status = 'in_progress',
    next_message_at = greatest(
      now(),
      ((date_trunc('day', coalesce(last_email_at, initial_sent_at) at time zone 'Africa/Lagos')
        + interval '1 day' + interval '9 hours') at time zone 'Africa/Lagos')
    )
where is_open = true
  and provider = 'paystack'
  and recovery_status = 'completed'
  and amount_kobo in (1499900, 1999900)
  and last_email_step in (
    'initial','followup_3h','help_12h','reminder_24h','reminder_48h',
    'reminder_72h','reminder_96h','reminder_120h','reminder_144h',
    'reminder_168h','reminder_192h','reminder_216h','reminder_240h',
    'reminder_264h'
  );
