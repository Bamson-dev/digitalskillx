-- Owner correction 2026-12-21: recovery only for AI Ads Masterclass
-- (₦14,999) and bundle (₦19,999). Cancel every queued recovery email
-- for upsells, Agency and any other product.
update public.payment_recovery_groups
set is_open = false,
    recovery_status = 'cancelled',
    next_message_at = null,
    updated_at = now()
where provider = 'paystack'
  and is_open = true
  and not (
    amount_kobo in (1499900, 1999900)
    and (
      course_id = '4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb'
      or product_id = '4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb'
      or lower(product_title) like '%ai ads automation masterclass%'
      or product_context->>'external_product_key' in ('ai-ads-automation-masterclass','ai-ads-masterclass-profit-kit','generic_paystack')
    )
  );
