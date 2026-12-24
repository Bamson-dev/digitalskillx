import type { Metadata } from "next";
import { StopSalesForm } from "@/components/funnel/funnel-client";

export const metadata: Metadata = { title: "Stop sales emails" };
export const dynamic = "force-dynamic";

/** Stop funnel promotions only. Access and account email continue. */
export default function StopSalesPage({
  searchParams,
}: {
  searchParams: { email?: string };
}) {
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-10">
      <div className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm">
        <h1 className="font-display text-2xl font-bold text-neutral-900">Stop sales emails</h1>
        <p className="mt-2 text-sm leading-6 text-neutral-700">
          This stops promotional emails about other products. It does not affect your course
          access, your account emails, or payment messages for orders you start.
        </p>
        <div className="mt-5">
          <StopSalesForm initialEmail={searchParams.email ?? ""} />
        </div>
      </div>
    </main>
  );
}
