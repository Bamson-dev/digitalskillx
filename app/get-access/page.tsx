import type { Metadata } from "next";
import { AccessRequestForm } from "@/components/access-request-form";
import { BrandLogo } from "@/components/marketplace/brand-logo";
import { supportEmail } from "@/lib/access-requests";
import { ACCESS_PRODUCTS, cleanProductKeys } from "@/lib/access-requests-shared";

export const metadata: Metadata = { title: "Get your access", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function GetAccessPage({ searchParams }: { searchParams: { p?: string | string[] } }) {
  const preselected = cleanProductKeys([searchParams.p ?? ""].flat());
  return (
    <div className="min-h-screen bg-white text-neutral-900">
      <main className="mx-auto max-w-xl px-4 py-8 sm:py-12">
        <BrandLogo />
        <AccessRequestForm
          products={ACCESS_PRODUCTS.map(({ key, title, price }) => ({ key, title, price }))}
          preselected={preselected}
          support={await supportEmail()}
        />
      </main>
    </div>
  );
}
