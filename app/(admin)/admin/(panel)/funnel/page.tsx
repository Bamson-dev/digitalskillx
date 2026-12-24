import type { Metadata } from "next";
import { FunnelPanel } from "@/components/admin/funnel-panel";

export const metadata: Metadata = { title: "Student Funnel" };
export const dynamic = "force-dynamic";

export default function AdminFunnelPage() {
  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold text-neutral-900">Student Funnel</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Student pricing, offer map, one-click setting and funnel sales by type.
        </p>
      </header>
      <FunnelPanel />
    </div>
  );
}
