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
await line("Auto-fixed access (24h)",
  `select count(*)::int n from access_auto_fixes where created_at > now() - interval '24 hours'`,
  r => `Auto-fixed access (24h): ${r[0].n}`);
await line("Reusable card authorizations",
  `select count(*) filter (where reusable)::int reusable, count(*)::int total from funnel_saved_authorizations`,
  r => `Reusable card authorizations: ${r[0].reusable} reusable of ${r[0].total} saved`);
await c.end();
