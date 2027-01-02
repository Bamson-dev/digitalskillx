import type { Metadata } from "next";
import { AccessBotPanel, AccessDecision } from "@/components/admin/access-requests-panel";
import { Card, CardHeader } from "@/components/ui/card";
import { readBotConfig } from "@/lib/access-bot";
import { listAccessRequests } from "@/lib/access-requests";
import { lagosTime, productLines } from "@/lib/access-requests-shared";
import { requireAdmin } from "@/lib/auth";

export const metadata: Metadata = { title: "Access requests" };
export const dynamic = "force-dynamic";

export default async function AccessRequestsPage() {
  await requireAdmin();
  const [config, rows] = await Promise.all([readBotConfig(), listAccessRequests()]);
  const open = rows.filter((r) => r.status === "pending" || r.status === "processing");
  const closed = rows.filter((r) => r.status === "approved" || r.status === "rejected");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Access requests</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Buyers who paid on Nestuge fill the page at /get-access. Check the payment, then approve here or in Telegram.
        </p>
      </div>
      <Card>
        <CardHeader title="Telegram bot" />
        {/* Only the username and the link state reach the browser, never the token. */}
        <AccessBotPanel username={config?.bot_token ? config.bot_username : null} linked={Boolean(config?.owner_chat_id)} />
      </Card>
      <Card>
        <CardHeader title={`Waiting (${open.length})`} />
        {open.length === 0 ? <p className="text-sm text-muted">No open requests.</p> : null}
        <ul className="divide-y divide-neutral-200">
          {open.map((r) => (
            <li key={r.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
              <p className="font-medium">{r.full_name}</p>
              <p className="break-all text-sm">{r.email}</p>
              <p className="text-sm text-muted">{productLines(r.product_keys).join(", ")} · {lagosTime(r.created_at)}</p>
              {r.last_error ? <p className="text-sm text-red-700">Last try failed: {r.last_error}</p> : null}
              <AccessDecision id={r.id} />
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Done" />
        {closed.length === 0 ? <p className="text-sm text-muted">Nothing yet.</p> : null}
        <ul className="divide-y divide-neutral-200">
          {closed.map((r) => (
            <li key={r.id} className="py-3 text-sm first:pt-0 last:pb-0">
              <p>
                <span className="font-medium">{r.status === "approved" ? "Approved" : "Rejected"}:</span> {r.full_name},{" "}
                <span className="break-all">{r.email}</span>
              </p>
              <p className="text-muted">
                {productLines(r.product_keys).join(", ")}
                {r.decided_at ? ` · ${lagosTime(r.decided_at)}` : ""}
              </p>
              {r.result_note ? <p className="text-muted">{r.result_note}</p> : null}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
