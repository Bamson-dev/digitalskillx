#!/usr/bin/env node
/**
 * Certificate reconciliation CLI (student-wide repair).
 *
 * Dry-run (DEFAULT): read-only SQL audit — prints enrolled / eligible /
 * already-valid / missing / notification counts for every
 * certificate_enabled course. Nothing is written, nothing is sent.
 *
 * --apply: performs the repair through the running app's cron route
 * (POST-equivalent GET /api/cron/certificate-reconcile?apply=1, Bearer
 * CRON_SECRET), which issues missing certificates via the existing
 * issuance function and sends exactly ONE corrected notification per
 * certificate whose original email was never tracked as delivered
 * (monitor key cert:<certificate_id>; suppressed/bounced are never
 * resent; reruns skip certificates that already have a monitor record).
 * If the app is unreachable the script ABORTS — it never sends
 * unreconciled email itself.
 *
 * Requires DATABASE_URL; --apply also requires CRON_SECRET and the app
 * listening on PORT (default 3000). No secrets are printed; the report is
 * counts only.
 *
 * Usage (production, inside the app container):
 *   node scripts/certificate-reconcile.mjs            # dry run
 *   node scripts/certificate-reconcile.mjs --apply    # repair + notify
 */
import { pathToFileURL } from "node:url";

const APPLY = process.argv.includes("--apply");
const PORT = Number(process.env.PORT || 3000);

async function audit(client) {
  const { rows: courses } = await client.query(
    "select id, title from courses where certificate_enabled = true order by title",
  );
  const report = {
    enrolled: 0,
    eligible: 0,
    alreadyValid: 0,
    missing: 0,
    notificationsOwed: 0,
    delivered: 0,
    bouncedSuppressed: 0,
    perCourse: [],
  };
  for (const course of courses) {
    const { rows: [enrolled] } = await client.query(
      "select count(*)::int as n from enrollments where course_id = $1",
      [course.id],
    );
    const { rows: [eligible] } = await client.query(
      "select count(*)::int as n from enrollments where course_id = $1 and completed_at is not null",
      [course.id],
    );
    const { rows: [valid] } = await client.query(
      `select count(*)::int as n from enrollments e
         join certificates c on c.student_id = e.student_id and c.course_id = e.course_id
        where e.course_id = $1 and e.completed_at is not null and c.is_valid = true`,
      [course.id],
    );
    const missing = eligible.n - valid.n;
    report.enrolled += enrolled.n;
    report.eligible += eligible.n;
    report.alreadyValid += valid.n;
    report.missing += missing;
    report.perCourse.push({
      course: course.title,
      enrolled: enrolled.n,
      eligible: eligible.n,
      alreadyValid: valid.n,
      missing,
    });
  }
  const { rows: [owed] } = await client.query(
    `select count(*)::int as n from certificates c
      where c.course_id is not null and c.is_valid = true
        and not exists (
          select 1 from purchase_email_deliveries d
           where d.transaction_reference = 'cert:' || c.id::text
             and d.email_type = 'course_completion_certificate'
        )`,
  );
  const { rows: [delivered] } = await client.query(
    `select count(*)::int as n from purchase_email_deliveries
      where email_type = 'course_completion_certificate' and status = 'delivered'`,
  );
  const { rows: [bouncedSuppressed] } = await client.query(
    `select count(*)::int as n from purchase_email_deliveries
      where email_type = 'course_completion_certificate' and status in ('bounced', 'suppressed')`,
  );
  report.notificationsOwed = owed.n;
  report.delivered = delivered.n;
  report.bouncedSuppressed = bouncedSuppressed.n;
  return report;
}

function printReport(title, report) {
  console.log(`\n=== ${title} ===`);
  for (const row of report.perCourse ?? []) {
    console.log(
      `  ${row.course}: enrolled=${row.enrolled} eligible=${row.eligible} alreadyValid=${row.alreadyValid} missing=${row.missing}`,
    );
  }
  console.log(
    `  TOTAL enrolled=${report.enrolled} eligible=${report.eligible} alreadyValid=${report.alreadyValid} ` +
      `missing=${report.missing} notificationsOwed=${report.notificationsOwed} delivered=${report.delivered} ` +
      `bouncedSuppressed=${report.bouncedSuppressed}`,
  );
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error("[certificate-reconcile] DATABASE_URL is not set");
    process.exit(1);
  }
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const before = await audit(client);
    printReport(APPLY ? "BEFORE (audit)" : "DRY RUN — no writes, no sends", before);
    if (!APPLY) {
      console.log("\nDry run only. Re-run with --apply to issue missing certificates and send corrected notifications.");
      return;
    }

    const secret = process.env.CRON_SECRET;
    if (!secret) {
      console.error("[certificate-reconcile] CRON_SECRET is not set — aborting before any send.");
      process.exit(1);
    }
    const url = `http://127.0.0.1:${PORT}/api/cron/certificate-reconcile?apply=1`;
    let response;
    try {
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(280_000),
      });
    } catch (err) {
      console.error(
        `[certificate-reconcile] App unreachable at ${url} (${err.message}). Aborting — nothing was sent unreconciled.`,
      );
      process.exit(1);
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.ok) {
      console.error("[certificate-reconcile] Reconcile route failed:", result?.error ?? response.status);
      process.exit(1);
    }
    console.log("\n=== APPLY RESULT (app reconcile core) ===");
    console.log(
      `  created=${result.created} repaired=${result.repaired} emailed=${result.emailed} ` +
        `delivered=${result.delivered} bouncedSuppressed=${result.bouncedSuppressed} unresolved=${result.unresolved?.length ?? 0}`,
    );
    for (const u of result.unresolved ?? []) {
      console.log(`  unresolved: course=${u.courseId} reason=${u.reason}`);
    }

    const after = await audit(client);
    printReport("AFTER (audit)", after);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("[certificate-reconcile] FAILED:", err.message);
    process.exit(1);
  });
}
