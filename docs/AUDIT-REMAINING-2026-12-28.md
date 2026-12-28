# Remaining audit items, 28 Dec 2026

## Auto Coolify deploy
- Workflow .github/workflows/production-release.yml has deploy-production job, workflow_dispatch on main only, needs vars COOLIFY_API_BASE_URL, COOLIFY_APP_UUID and secret token; pins exact SHA, waits, health-checks.
- Coolify app auto-deploy is ON (verified 28 Dec health check). Proof without harm: next merged PR to main should trigger Coolify deployment automatically; compare deployment commit to merge SHA. No test commit to production.
- Price check: test:real-prices now runs inside test:unit, which CI enforces, bypassing the workflow-file 403. Mismatch blocks merge/deploy.

## Staging
- Runbook docs/CONTABO-DEPLOYMENT-RUNBOOK.md sections 58-67: separate Coolify app/project, staging hostname+TLS, staging Supabase/DB, DIGITALSKILLX_DEPLOYMENT_ENV=staging, staging-only CRON_SECRET, Paystack test mode, email allowlist only, no production secrets cloned.
- DMARC done: v=DMARC1; p=none; rua=mailto:Bamzonline01@gmail.com.
- Browser/Coolify step: create staging app + DB, set env, deploy main, health check.

## /ai-ad-offer/ dead checkout
- Buy buttons href="#checkout". Exact fix: main button to https://paystack.shop/pay/ai-ads-masterclass (₦14,999), bump/bundle to https://paystack.shop/pay/ai-ads-masterclass-profit-kit (₦19,999).
- WordPress: backup page/revision first, change only hrefs, compare, test signed-out stop at Paystack. Browser step.

## Report lines / card count
- scripts/report-lines.mjs in prod container prints Dashboard errors (24h), Auto-fixed access (24h), Reusable card authorizations.
- Admin funnel panel already shows "N reusable of M saved" (components/admin/funnel-panel.tsx).

## Agency email format (item 4, 28 Dec 2026)
- Status: Agency Emails 18-35 reformatted and Scheduled in Resend; Emails 12-17 were already sent unreformatted and cannot be changed. Item done in Resend; this note guards future sends.
- In code, Agency copy is lib/email/agency-emails-data.ts (Emails 9-35, exact v2 copy, no raw URLs, [checkout link] marker only) and rendering is lib/email/format-letter.ts, called by app/api/admin/agency-reformat/route.ts with buttonLabel "Join the AI Ad Agency Program". No other Agency email template exists in the repo.
- Buyer format enforced: personal letter (600px, Arial 17px/1.6, left-aligned, Bamidele sign-off), no raw URL visible in the HTML (link only behind the button and the "tap here" text link; the plain-text alternative carries the link, as text clients have no button), centered #C00000 button (align="center", margin 8px auto, bgcolor + same-colour gradient, white label), dark-mode proof (color-scheme + supported-color-schemes metas, explicit #ffffff background and #1A1A1A text inline on body/container/blocks).
- Fix made 28 Dec: button table was left-aligned (margin:8px 0); now centered, under-button line centered, supported-color-schemes meta added. Copy words unchanged.
- Guard: scripts/certification/test-agency-email-format.mjs renders every Agency email and asserts all of the above plus the exact caller label; wired into test:unit (CI) in scripts/certification/run-unit.mjs.
