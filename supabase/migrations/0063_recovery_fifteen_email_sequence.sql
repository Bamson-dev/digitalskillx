-- Fifteen-email recovery sequence: allow the new message step names.
-- Idempotent. Keeps every legacy value ('final_120h', 'final_48h') so old
-- rows stay valid; groups already mid-sequence keep their position by name.
alter table public.payment_recovery_messages
  drop constraint if exists payment_recovery_messages_step_check;
alter table public.payment_recovery_messages
  add constraint payment_recovery_messages_step_check
  check (step in (
    'initial','followup_3h','help_12h','reminder_24h','reminder_48h',
    'reminder_72h','reminder_96h','reminder_120h','reminder_144h',
    'reminder_168h','reminder_192h','reminder_216h','reminder_240h',
    'reminder_264h','final_288h','final_120h','final_48h','manual'
  ));
