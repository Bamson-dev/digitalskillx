#!/usr/bin/env node
// 07:00 report lines + card authorization count. Run in prod container:
// node scripts/report-lines.mjs
import pg from "pg";
const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL not set"); process.exit(2); }
const c = new pg.Client({ connectionString: url });
await c.connect();
async function line(label, sql, fmt) {
  try { const { rows } = await c.query(sql); console.log(fmt(rows)); }
  catch { console.log(`${label}: unavailable`); }
}
await line("Dashboard errors (24h)",
  `select page, count(*)::int n from dashboard_page_errors where created_at > now() - interval '24 hours' group by page`,
  r => { const t = r.reduce((a,x)=>a+x.n,0); return t===0 ? "Dashboard errors (24h): 0" : `Dashboard errors (24h): ${t} (${r.map(x=>`${x.page}: ${x.n}`).join(", ")})`; });
// Successful payments recorded in the last 24h (transactions.created_at is
// when the payment was recorded here, within minutes of payment for
// webhook/backfill rows).
await line("Payments (24h)",
  `select currency, count(*)::int n, coalesce(sum(amount),0)::bigint total_minor
     from transactions
    where status = 'success' and created_at > now() - interval '24 hours'
    group by currency order by n desc`,
  r => { const t = r.reduce((a,x)=>a+x.n,0); return t===0 ? "Payments (24h): 0 successful" : `Payments (24h): ${t} successful (${r.map(x=>`${x.currency} ${(Number(x.total_minor)/100).toLocaleString("en-NG")} x${x.n}`).join(", ")})`; });
// Course accesses granted from purchases in the last 24h. A bundle grants
// two enrolments for one payment, so this can exceed the payment count.
await line("Access granted (24h)",
  `select count(*)::int n, count(distinct student_id)::int students
     from enrollments
    where source = 'purchase' and enrolled_at > now() - interval '24 hours'`,
  r => `Access granted (24h): ${r[0].n} course enrolments for ${r[0].students} students`);
// Auto-fixes broken down by which safety net granted the access
// (access_auto_fixes.source: paystack_backfill, payment_return, ...).
await line("Auto-fixed access (24h)",
  `select source, count(*)::int n from access_auto_fixes
    where created_at > now() - interval '24 hours'
    group by source order by n desc, source`,
  r => { const t = r.reduce((a,x)=>a+x.n,0); return t===0 ? "Auto-fixed access (24h): 0" : `Auto-fixed access (24h): ${t} (${r.map(x=>`${x.source}: ${x.n}`).join(", ")})`; });
// Outstanding unmatched payments, all time (actionable, not a 24h window):
// successful payments with no enrolment for that student+course, plus
// verified payments still held before fulfilment.
await line("Unmatched payments",
  `select
     (select count(*)::int from transactions t
       where t.status = 'success'
         and not exists (select 1 from enrollments e
                          where e.student_id = t.student_id
                            and e.course_id = t.course_id)) as success_no_enrolment,
     (select count(*)::int from transactions
       where status = 'pending'
         and paystack_data->>'fulfillment_status' = 'attribution_required') as attribution_required,
     (select count(*)::int from transactions
       where status = 'pending'
         and paystack_data->>'fulfillment_status' = 'awaiting_course_publish') as awaiting_course_publish,
     (select count(*)::int from transactions
       where status = 'pending'
         and paystack_data->>'fulfillment_status' in ('fulfillment_failed','payment_verified')) as fulfilment_incomplete`,
  r => `Unmatched payments: ${r[0].success_no_enrolment} successful without enrolment, ${r[0].attribution_required} attribution_required, ${r[0].awaiting_course_publish} awaiting_course_publish, ${r[0].fulfilment_incomplete} fulfilment incomplete`);
await line("Paid but no access",
  `select count(*)::int n from transactions t where t.status='success' and t.created_at > now() - interval '30 days' and not exists (select 1 from enrollments e where e.student_id=t.student_id and e.course_id=t.course_id)`,
  r => `Paid but no access: ${r[0].n}`);
await line("Bachs dollar sales (24h)",
  `select count(*)::int n, coalesce(sum(amount),0)::bigint total_minor from transactions where provider='bachs' and status='success' and currency='USD' and created_at > now() - interval '24 hours'`,
  r => `Bachs dollar sales (24h): ${r[0].n} sales, $${(Number(r[0].total_minor)/100).toFixed(2)}`);
await line("Bachs refunds (30d, access kept - owner decides)",
  `select reference, provider_data->'bachs_refund' as refund from transactions where provider='bachs' and provider_data ? 'bachs_refund' and (provider_data->'bachs_refund'->>'at')::timestamptz > now() - interval '30 days' order by provider_data->'bachs_refund'->>'at' desc limit 20`,
  r => r.length===0 ? "Bachs refunds (30d, access kept - owner decides): 0" : `Bachs refunds (30d, access kept - owner decides): ${r.length} (${r.map(x=>x.reference+" $"+(x.refund?.amount??"?")).join(", ")})`);
await line("Reusable card authorizations",
  `select count(*) filter (where reusable)::int reusable, count(*)::int total from funnel_saved_authorizations`,
  r => `Reusable card authorizations: ${r[0].reusable} reusable of ${r[0].total} saved`);
await c.end();
