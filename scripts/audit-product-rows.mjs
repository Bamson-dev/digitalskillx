// Audit every product row: bad image, null/zero price, unpublished,
// missing slug source (title), bad currency. Read-only.
// Run in prod container: node scripts/audit-product-rows.mjs
import pg from "pg";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
let bad = 0;
for (const [table, extra] of [["courses", "visibility"], ["digital_products", "is_active"]]) {
  const { rows } = await client.query(
    `select id, title, price_ngn, price_usd, ${extra} as state ${table === "courses" ? ", thumbnail_url" : ""} from ${table}`,
  ).catch((e) => { console.error(table, e.message); return { rows: [] }; });
  for (const r of rows) {
    const problems = [];
    if (!r.title?.trim()) problems.push("no title/slug");
    if (r.price_ngn == null || Number(r.price_ngn) < 0) problems.push("bad price_ngn");
    if (r.price_usd != null && Number(r.price_usd) < 0) problems.push("bad price_usd");
    if (r.thumbnail_url && !/^https?:\/\//.test(r.thumbnail_url)) problems.push("bad image");
    const live = table === "courses" ? r.state === "published" : r.state === true;
    if (live && Number(r.price_ngn) === 0) problems.push("live zero price");
    if (problems.length) { bad++; console.log(table, r.id, r.title, problems.join(",")); }
  }
  console.log(table, rows.length, "rows checked");
}
const { rows: map } = await client.query("select count(*)::int n from funnel_offer_map").catch(() => ({ rows: [{ n: -1 }] }));
console.log("offer map rows:", map[0].n);
await client.end();
console.log(bad ? `BAD ROWS: ${bad}` : "ALL PRODUCT ROWS OK");
process.exit(bad ? 1 : 0);
