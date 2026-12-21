-- Global email suppression (owner directive 2026-12-21): every bounced,
-- complained, provider-suppressed or opted-out address is suppressed for
-- all future app email (recovery, agency/campaign, access, broadcasts).
-- Backfill both suppression tables from each other and from bounced
-- recovery messages. Idempotent.
insert into public.email_suppressions (email, reason, source)
select lower(email),
       case when reason = 'complaint' then 'complaint'
            when reason = 'opt_out' then 'unsubscribe'
            else 'bounce' end,
       'payment_recovery_backfill'
from public.payment_recovery_suppressions
on conflict (email) do nothing;

insert into public.email_suppressions (email, reason, source)
select distinct lower(to_email), 'bounce', 'payment_recovery_bounced_backfill'
from public.payment_recovery_messages
where status in ('bounced', 'complained', 'suppressed')
on conflict (email) do nothing;

insert into public.payment_recovery_suppressions (email, reason, detail)
select lower(email),
       case when reason = 'complaint' then 'complaint'
            when reason = 'unsubscribe' then 'opt_out'
            else 'hard_bounce' end,
       'global_suppression_backfill'
from public.email_suppressions
on conflict (email) do nothing;
