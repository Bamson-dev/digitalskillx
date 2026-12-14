import type { Metadata } from "next";
import Link from "next/link";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Set new password" };
export const dynamic = "force-dynamic";

export default async function ResetPasswordPage() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="text-xl font-bold">This reset link is not working</h1>
          <p className="mt-1 text-sm text-muted">
            The link may have expired or already been used. Request a new one and
            we will email it to you right away.
          </p>
        </div>
        <Link
          href="/forgot-password"
          className="block w-full rounded-lg bg-brand px-4 py-2 text-center text-sm font-semibold text-white hover:opacity-90"
        >
          Request a new reset link
        </Link>
        <p className="text-center text-sm text-muted">
          Still stuck? Contact{" "}
          <a
            href="mailto:courses@digitalskillx.com"
            className="font-medium text-brand hover:underline"
          >
            courses@digitalskillx.com
          </a>
          .
        </p>
      </div>
    );
  }

  return <ResetPasswordForm />;
}
