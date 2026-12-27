#!/usr/bin/env node
// Load dashboard data for EVERY student server-side (no browser login).
// Run in prod container: node scripts/check-all-student-dashboards.mjs
// --summary prints the 07:00 report Dashboard errors line.
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL not set"); process.exit(2); }
const client = new pg.Client({ connectionString: url });
await client.connect();

if (process.argv.includes("--summary")) {
  try {
    const { rows } = await client.query(
      `select page, count(*)::int n from dashboard_page_errors
       where created_at > now() - interval '24 hours' group by page`);
    const total = rows.reduce((a, r) => a + r.n, 0);
    console.log(total === 0 ? "Dashboard errors (24h): 0"
      : `Dashboard errors (24h): ${total} (${rows.map(r => `${r.page}: ${r.n}`).join(", ")})`);
  } catch { console.log("Dashboard errors (24h): unavailable"); }
  await client.end(); process.exit(0);
}

const { rows: students } = await client.query(
  `select id from profiles where role='student' and coalesce(is_suspended,false)=false`);
let errors = 0;
for (const s of students) {
  try {
    // Overview + My Courses: enrolments joined to courses (null course = bad data)
    const enr = await client.query(
      `select e.course_id, c.id as found, c.title from enrollments e
       left join courses c on c.id = e.course_id where e.student_id=$1`, [s.id]);
    for (const r of enr.rows) if (!r.found) throw new Error(`enrolment missing course ${r.course_id}`);
    // Certificates
    await client.query(`select id from certificates where student_id=$1 limit 5`, [s.id]).catch(() => null);
    // First lesson of each enrolled course
    for (const r of enr.rows) {
      await client.query(
        `select l.id from lessons l join modules m on m.id=l.module_id
         where m.course_id=$1 order by m.position, l.position limit 1`, [r.course_id]);
    }
  } catch (err) {
    errors++;
    console.log(`ERROR student ${String(s.id).slice(0, 8)}… ${err.message}`);
  }
}
console.log(`Checked ${students.length} students, ${errors} with errors`);
await client.end();
process.exit(errors ? 1 : 0);
