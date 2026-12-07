import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { Card } from "@/components/ui/card";
import {
  DELIVERY_FILTERS,
  PAGE_SIZE,
  listPurchaseEmailDeliveries,
  purchaseEmailOverview,
  type PurchaseEmailFilters,
} from "@/lib/purchase-email/admin-data";
import { recoverPurchaseEmailAction, resendPurchaseEmailAction } from "./actions";

export const metadata: Metadata = { title: "Purchase emails" };
export const dynamic = "force-dynamic";

type SP = Record<string, string | undefined>;

function lagos(ts: unknown) {
  if (typeof ts !== "string") return "—";
  return new Date(ts).toLocaleString("en-NG", {
    timeZone: "Africa/Lagos",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function qs(sp: SP, patch: SP) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...sp, ...patch })) if (v) p.set(k, v);
  return p.toString();
}

const STATUS_LABEL: Record<string, string> = {
  pending: "Pending",
  accepted: "Accepted (awaiting delivery confirmation)",
  delivered: "Delivered",
  delayed: "Delayed",
  bounced: "Bounced",
  suppressed: "Suppressed",
  failed: "Failed",
};

export default async function PurchaseEmailsPage({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const filters: PurchaseEmailFilters = {
    status: searchParams.status,
    q: searchParams.q,
    page: Number(searchParams.page ?? 1) || 1,
  };
  const [{ rows, total, page, error }, overview] = await Promise.all([
    listPurchaseEmailDeliveries(filters),
    purchaseEmailOverview(),
  ]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const cards: Array<[string, string]> = [
    ["Successful purchases", String(overview.purchases)],
    ["Emails submitted", String(overview.submitted)],
    ["Delivered (provider-confirmed)", String(overview.delivered)],
    ["Awaiting confirmation", String(overview.awaitingConfirmation)],
    ["Failed sends", String(overview.failed)],
    ["Automatic retries", String(overview.retries)],
    ["Bounced", String(overview.bounced)],
    ["Suppressed", String(overview.suppressed)],
    ["Purchases missing course access", String(overview.missingAccess)],
    ["Needing intervention", String(overview.interventionNeeded)],
  ];

  const alerts: string[] = [];
  if (overview.missingAccess > 0) {
    alerts.push(
      `${overview.missingAccess} verified purchase(s) have no course enrolment. The monitor repairs these through the verified fulfilment path on its next cycle.`,
    );
  }
  if (overview.undeliveredBeyondWindow > 0) {
    alerts.push(
      `${overview.undeliveredBeyondWindow} purchase email(s) still have no confirmed delivery after 24 hours. They are being resolved against Resend and retried only on confirmed failure.`,
    );
  }
  if (overview.heldPayments > 0) {
    alerts.push(
      `${overview.heldPayments} external payment(s) are held pending product attribution or course publish. They are re-verified every monitor cycle and fulfilled only on conclusive evidence.`,
    );
  }
  if (overview.interventionNeeded > 0) {
    alerts.push(
      `${overview.interventionNeeded} purchase email(s) are flagged for intervention (bounced, suppressed or retries exhausted). Course access is preserved for those students.`,
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Purchase emails</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Delivery monitoring for purchase confirmation and course access emails. A send is only
          counted as delivered when Resend confirms it; acceptance alone is shown as awaiting
          confirmation. Failed sends retry automatically with backoff — bounced and suppressed
          addresses are never resent and are flagged here instead.
        </p>
      </div>

      {searchParams.msg ? (
        <p className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{searchParams.msg}</p>
      ) : null}
      {searchParams.err ? (
        <p className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">{searchParams.err}</p>
      ) : null}
      {error ? (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Could not load delivery records: {error}. Apply migration 0060 if the tables are missing.
        </p>
      ) : null}

      {alerts.length ? (
        <div className="space-y-2">
          {alerts.map((a) => (
            <p key={a} className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {a}
            </p>
          ))}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {cards.map(([label, value]) => (
          <Card key={label}>
            <p className="text-xs uppercase tracking-wide text-muted">{label}</p>
            <p className="text-2xl font-bold">{value}</p>
          </Card>
        ))}
      </div>

      <Card>
        <h2 className="text-base font-semibold">Recover access with an alternative email</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          For a buyer whose registered email bounced or was suppressed and who cannot receive a
          password reset either. The buyer provides an alternative email through private support;
          verify their payment (Paystack reference and amount) and identity first, then attest both
          below. The payment is re-verified with Paystack before anything changes. The login email
          is updated and a fresh access email is sent to the new address — the old address is never
          emailed again, and one recovery is allowed per purchase.
        </p>
        <form action={recoverPurchaseEmailAction} className="mt-3 flex max-w-3xl flex-col gap-3">
          <div className="flex flex-wrap gap-3">
            <input
              name="transaction_reference"
              required
              placeholder="Transaction reference (e.g. T123456789)"
              className="min-w-64 flex-1 rounded-md border px-3 py-2 text-sm"
            />
            <input
              name="new_email"
              type="email"
              required
              placeholder="Customer's alternative email"
              className="min-w-64 flex-1 rounded-md border px-3 py-2 text-sm"
            />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="payment_verified" required className="mt-0.5" />
            Payment verified — the reference and ₦ amount match the customer&apos;s Paystack payment.
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="identity_verified" required className="mt-0.5" />
            Identity verified — the customer proved this is their purchase through private support.
          </label>
          <div>
            <button type="submit" className="rounded-md border px-3 py-2 text-sm font-medium">
              Update email &amp; send fresh access email
            </button>
          </div>
        </form>
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={`/admin/purchase-emails?${qs(searchParams, { status: undefined, page: undefined })}`}
          className="rounded-full border px-3 py-1 text-sm"
        >
          All
        </Link>
        {DELIVERY_FILTERS.map((s) => (
          <Link
            key={s}
            href={`/admin/purchase-emails?${qs(searchParams, { status: s, page: undefined })}`}
            className={`rounded-full border px-3 py-1 text-sm ${filters.status === s ? "bg-black text-white" : ""}`}
          >
            {s.replace("_", " ")}
          </Link>
        ))}
        <form method="get" className="ml-auto flex gap-2">
          {filters.status ? <input type="hidden" name="status" value={filters.status} /> : null}
          <input
            name="q"
            defaultValue={filters.q ?? ""}
            placeholder="Search email or reference"
            className="rounded-md border px-3 py-1.5 text-sm"
          />
          <button type="submit" className="rounded-md border px-3 py-1.5 text-sm">
            Search
          </button>
        </form>
      </div>

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[1100px] text-left text-sm">
          <thead>
            <tr className="border-b bg-gray-50 text-xs uppercase tracking-wide text-muted">
              <th className="px-3 py-2">Customer</th>
              <th className="px-3 py-2">Course</th>
              <th className="px-3 py-2">Payment reference</th>
              <th className="px-3 py-2">Provider</th>
              <th className="px-3 py-2">Payment</th>
              <th className="px-3 py-2">Enrolment</th>
              <th className="px-3 py-2">Email status</th>
              <th className="px-3 py-2">Resend message ID</th>
              <th className="px-3 py-2">Attempts</th>
              <th className="px-3 py-2">Latest failure</th>
              <th className="px-3 py-2">Last attempt</th>
              <th className="px-3 py-2">Next retry</th>
              <th className="px-3 py-2">Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b align-top">
                <td className="px-3 py-2">
                  {r.recipient}
                  <span className="block text-xs text-muted">{r.email_type}</span>
                  {r.flagged_for_intervention ? (
                    <span className="block text-xs font-semibold text-red-700">Needs intervention</span>
                  ) : null}
                  {r.recovered_at ? (
                    <span className="block text-xs text-muted">
                      Recovered to this address {lagos(r.recovered_at)}
                    </span>
                  ) : null}
                </td>
                <td className="px-3 py-2">{r.courseTitle ?? "—"}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.transaction_reference}</td>
                <td className="px-3 py-2">{r.paymentProvider === "bachs" ? "Bachs" : "Paystack"}</td>
                <td className="px-3 py-2">{r.paymentStatus ?? "—"}</td>
                <td className="px-3 py-2">{r.enrolled === null ? "—" : r.enrolled ? "Enrolled" : "Missing"}</td>
                <td className="px-3 py-2">
                  {STATUS_LABEL[r.status] ?? r.status}
                  {r.status === "delivered" && r.delivered_at ? (
                    <span className="block text-xs text-muted">{lagos(r.delivered_at)}</span>
                  ) : null}
                </td>
                <td className="px-3 py-2 font-mono text-xs">{r.provider_message_id ?? "—"}</td>
                <td className="px-3 py-2">{r.attempt_count}</td>
                <td className="px-3 py-2 text-xs">{r.last_error ?? "—"}</td>
                <td className="px-3 py-2">{lagos(r.last_attempt_at)}</td>
                <td className="px-3 py-2">{lagos(r.next_retry_at)}</td>
                <td className="px-3 py-2">
                  {/* The resend action re-verifies with Paystack; it stays
                      gated to Paystack rows until Bachs resend is authorised. */}
                  {r.email_type === "paystack_course_access" && r.paymentProvider !== "bachs" ? (
                    <form action={resendPurchaseEmailAction}>
                      <input type="hidden" name="transaction_reference" value={r.transaction_reference} />
                      <button type="submit" className="rounded-md border px-2 py-1 text-xs">
                        Resend Purchase Email
                      </button>
                    </form>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={13} className="px-3 py-6 text-center text-muted">
                  No purchase email records match this filter yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <div className="flex items-center gap-3 text-sm">
        <span>
          Page {page} of {pages} ({total} records)
        </span>
        {page > 1 ? (
          <Link className="underline" href={`/admin/purchase-emails?${qs(searchParams, { page: String(page - 1) })}`}>
            Previous
          </Link>
        ) : null}
        {page < pages ? (
          <Link className="underline" href={`/admin/purchase-emails?${qs(searchParams, { page: String(page + 1) })}`}>
            Next
          </Link>
        ) : null}
      </div>
    </div>
  );
}
