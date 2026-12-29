# Paystack webhook routing: one endpoint for DigitalSkillX + LeadThur

Paystack allows a single webhook URL per account, and both brands share
the account. The old router host, `backend.leadthur.com`, lived on the
retired 167 server and now answers 522, so the webhook lives on
DigitalSkillX (207) and forwards to LeadThur (also 207).

## Design

```
Paystack ──POST──▶ https://www.digitalskillx.com/api/webhooks/paystack   (207)
                     │
                     ├─ verifies x-paystack-signature (HMAC-SHA512, account secret)
                     ├─ DigitalSkillX handling: native checkout, Payment Page
                     │  products, recovery, saved-card capture (unchanged)
                     └─ forwards the raw body + original x-paystack-signature
                        to LEADTHUR_PAYSTACK_WEBHOOK_URL (207 internal),
                        in parallel; LeadThur verifies the HMAC itself
```

Rules that make it reliable:

- **Only verified events are relayed.** The forwarder runs only after
  the Paystack HMAC checks out, so the endpoint is never an open relay
  into LeadThur's internal address.
- **Raw bytes, original signature.** Nothing is re-serialized or
  re-signed; LeadThur's existing Paystack verification works unchanged.
  Forwarded requests carry `x-dsx-forwarded-from: digitalskillx` so
  LeadThur can tell a relayed delivery from a direct one, and so a
  relayed event that somehow comes back is never forwarded again
  (loop guard).
- **LeadThur handoffs are untouched.** Signed
  LeadThur → DigitalSkillX handoff requests (`x-leadthur-signature`)
  keep their existing path and are never forwarded.
- **Failure = Paystack redelivery.** The forward retries once on a
  network error or 5xx (10s timeout per attempt). If LeadThur still
  does not accept the event and DigitalSkillX handling succeeded, the
  endpoint answers **502**, so Paystack redelivers to both brands.
  Both sides are idempotent by reference, so redelivery only completes
  the missing half. DigitalSkillX buyers are additionally covered by
  the 5-minute access safety net either way.
- **Unconfigured = previous behaviour.** With
  `LEADTHUR_PAYSTACK_WEBHOOK_URL` unset or invalid (including a
  DigitalSkillX host, which would loop), forwarding is off and
  DigitalSkillX handles events exactly as before — but the health
  check below treats that as down in production and emails the owner.

## Health check (every 10 minutes)

`scripts/access-safety-scheduler.mjs` probes, independently of the
backfill cycle and under its own advisory lock (one replica per slot):

1. local `GET /api/webhooks/paystack` — must answer 200 with
   `leadthurForwardConfigured: true`;
2. the public URL (`PAYSTACK_WEBHOOK_PUBLIC_URL`, default
   `https://www.digitalskillx.com/api/webhooks/paystack`; `"off"`
   skips this leg);
3. LeadThur: `LEADTHUR_HEALTH_URL` strictly (2xx = up) when set,
   otherwise `LEADTHUR_PAYSTACK_WEBHOOK_URL` for reachability (any HTTP
   answer except 502/503/504/522–524 counts as up, since the webhook
   route is POST-only).

On failure it emails **Bamzonline01@gmail.com** via Resend: once on
the transition to down, then at most every 6 hours while down, plus
one recovery email. On staging it only logs.

## Cutover checklist (207)

1. Set `LEADTHUR_PAYSTACK_WEBHOOK_URL` in the DigitalSkillX Coolify
   app to LeadThur's internal address on 207 (container/host + port +
   its Paystack webhook path). Internal `http://` is fine on the same
   host/network; integrity comes from the Paystack signature. Set
   `LEADTHUR_HEALTH_URL` too if LeadThur exposes a health route.
2. Confirm LeadThur verifies webhooks with the same Paystack account
   secret and fulfils idempotently by reference, and that it does not
   re-forward DigitalSkillX products back as raw Paystack events
   (the signed handoff remains the only LeadThur → DigitalSkillX path).
3. Deploy, then check `GET https://www.digitalskillx.com/api/webhooks/paystack`
   returns `leadthurForwardConfigured: true`.
4. In the Paystack dashboard, set the webhook URL to
   `https://www.digitalskillx.com/api/webhooks/paystack`. Remove any
   `backend.leadthur.com` webhook/DNS routing.
5. Watch the scheduler log for the first healthy 10-minute check and
   the next real payment fulfilling on both brands. No test payment.

## 167 audit

Grepped the repo for the retired server before this change: no `167.*`
address, no `backend.leadthur.com`, and no `vmi3312466` anywhere. The
only server address present is 207 (`207.180.248.233`) in the Contabo
runbook/status docs. LeadThur references in code are the signed-handoff
protocol and product-identification guards, not network addresses. The
dead host is named in this doc, the env example and alert text only as
a warning never to route to it.
