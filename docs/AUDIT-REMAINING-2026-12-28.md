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
