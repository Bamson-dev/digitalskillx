"use client";

import Image from "next/image";
import { useFormState } from "react-dom";
import { Card, CardHeader } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  AdminInlineFeedback,
  AdminSaveButton,
  useFormStateSaveUx,
} from "@/components/admin/admin-save-ux";
import {
  saveEmailSettings,
  saveIntegrationSettings,
  savePlatformSettings,
  saveTelegramSettings,
  type SettingsState,
} from "@/app/(admin)/admin/(panel)/settings/actions";
import type { TelegramClickTotal } from "@/lib/telegram-visibility";
import type { PlatformSettingsValues } from "@/lib/platform-settings-shared";
import { TIMEZONE_OPTIONS } from "@/lib/platform-settings-shared";
import { CertificateTemplateSettings } from "@/components/admin/certificate-template-settings";
import {
  DEFAULT_CERTIFICATE_TEMPLATE_KEY,
  normalizeCertificateTemplateKey,
  type CertificateTemplateKey,
} from "@/lib/certificate-templates";

const initial: SettingsState = {};

type CategoryMapping = {
  id: string;
  name: string;
  template_key: string | null;
};

function PlatformSettingsForm({ settings }: { settings: PlatformSettingsValues }) {
  const [state, action] = useFormState(savePlatformSettings, initial);
  const { label } = useFormStateSaveUx(state, {
    successToast: "Platform settings saved successfully.",
    idleLabel: "Save Changes",
  });

  return (
    <Card>
      <CardHeader
        title="Platform settings"
        description="Branding and regional defaults for the storefront."
      />
      <form action={action} className="space-y-4" encType="multipart/form-data">
        <div>
          <Label htmlFor="platform_name">Platform name</Label>
          <Input
            id="platform_name"
            name="platform_name"
            defaultValue={settings.platform_name}
            required
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="logo">Logo upload</Label>
            <Input id="logo" name="logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" />
            {settings.logo_url ? (
              <div className="relative mt-2 h-12 w-40">
                <Image
                  src={settings.logo_url}
                  alt="Current logo"
                  fill
                  className="object-contain object-left"
                  unoptimized
                />
              </div>
            ) : (
              <p className="mt-1 text-xs text-muted">PNG, JPG, WebP, or SVG · max 2 MB</p>
            )}
          </div>
          <div>
            <Label htmlFor="favicon">Favicon upload</Label>
            <Input
              id="favicon"
              name="favicon"
              type="file"
              accept="image/png,image/x-icon,image/vnd.microsoft.icon,image/jpeg,image/webp"
            />
            {settings.favicon_url ? (
              <div className="relative mt-2 h-8 w-8">
                <Image
                  src={settings.favicon_url}
                  alt="Current favicon"
                  fill
                  className="object-contain"
                  unoptimized
                />
              </div>
            ) : (
              <p className="mt-1 text-xs text-muted">ICO, PNG, or WebP · max 2 MB</p>
            )}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="primary_color">Primary color</Label>
            <Input
              id="primary_color"
              name="primary_color"
              type="color"
              defaultValue={settings.primary_color}
              className="h-12 w-full max-w-[12rem] cursor-pointer p-1"
            />
            <p className="mt-1 text-xs text-muted">Current: {settings.primary_color}</p>
          </div>
          <div>
            <Label htmlFor="default_timezone">Default timezone</Label>
            <Select
              id="default_timezone"
              name="default_timezone"
              defaultValue={settings.default_timezone}
            >
              {TIMEZONE_OPTIONS.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <AdminSaveButton label={label}>{label}</AdminSaveButton>
        <AdminInlineFeedback state={state} />
      </form>
    </Card>
  );
}

function EmailSettingsForm({ settings }: { settings: PlatformSettingsValues }) {
  const [state, action] = useFormState(saveEmailSettings, initial);
  const { label } = useFormStateSaveUx(state, {
    successToast: "Email settings saved successfully.",
    idleLabel: "Save Changes",
  });

  return (
    <Card>
      <CardHeader
        title="Email settings"
        description="Display name and reply-to for Resend. From address is RESEND_FROM_EMAIL in Coolify (courses@digitalskillx.com)."
      />
      <form action={action} className="space-y-4">
        <div>
          <Label htmlFor="email_sender_name">Sender name</Label>
          <Input
            id="email_sender_name"
            name="email_sender_name"
            defaultValue={settings.email_sender_name ?? ""}
            required
          />
        </div>
        <div>
          <Label htmlFor="email_reply_to">Reply-to email address</Label>
          <Input
            id="email_reply_to"
            name="email_reply_to"
            type="email"
            defaultValue={settings.email_reply_to ?? ""}
            placeholder="support@digitalskillx.com"
          />
        </div>
        <AdminSaveButton label={label}>{label}</AdminSaveButton>
        <AdminInlineFeedback state={state} />
      </form>
    </Card>
  );
}

function IntegrationSettingsForm({
  youtubeConfigured,
  deepseekConfigured,
  paystackConfigured,
  serviceRoleConfigured,
  emailConfigured,
}: {
  youtubeConfigured: boolean;
  deepseekConfigured: boolean;
  paystackConfigured: boolean;
  serviceRoleConfigured: boolean;
  emailConfigured: boolean;
}) {
  const [state, action] = useFormState(saveIntegrationSettings, initial);
  const { label } = useFormStateSaveUx(state, {
    successToast: "Integration settings saved successfully.",
    idleLabel: "Save Changes",
  });

  return (
    <Card>
      <CardHeader
        title="Integrations"
        description="API keys stored in Supabase (recommended). Coolify env vars often do not reach Next.js route handlers."
      />
      <form action={action} className="space-y-4">
        <div>
          <Label htmlFor="youtube_api_key">YouTube Data API key</Label>
          <Input
            id="youtube_api_key"
            name="youtube_api_key"
            type="password"
            autoComplete="off"
            placeholder={youtubeConfigured ? "Key saved — paste to replace" : "AIzaSy…"}
          />
          <p className="mt-1 text-xs text-muted">
            {youtubeConfigured
              ? "A key is configured. Paste a new value only if you need to replace it."
              : "Required for Admin → Courses → Import lessons (YouTube playlist/video)."}
          </p>
        </div>
        <div>
          <Label htmlFor="deepseek_api_key">DeepSeek API key</Label>
          <Input
            id="deepseek_api_key"
            name="deepseek_api_key"
            type="password"
            autoComplete="off"
            placeholder={deepseekConfigured ? "Key saved — paste to replace" : "sk-…"}
          />
          <p className="mt-1 text-xs text-muted">
            {deepseekConfigured
              ? "A key is configured for AI course copy generation."
              : "Required for Generate with AI on the course edit form."}
          </p>
        </div>
        <div>
          <Label htmlFor="paystack_secret_key">Paystack secret key</Label>
          <Input
            id="paystack_secret_key"
            name="paystack_secret_key"
            type="password"
            autoComplete="off"
            placeholder={paystackConfigured ? "Key saved — paste to replace" : "sk_live_… or sk_test_…"}
          />
          <p className="mt-1 text-xs text-muted">
            {paystackConfigured
              ? "Paystack checkout is configured for paid enrollments."
              : "Required for Enroll Now on paid courses. Coolify env vars often do not reach Next.js — saving here is recommended."}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-muted/30 px-3 py-3 text-sm">
          <p className="font-medium text-foreground">Transactional email (Resend)</p>
          <p className="mt-1 text-xs text-muted">
            {emailConfigured
              ? "Resend API key is available in the server runtime. Sender: courses@digitalskillx.com via Coolify (RESEND_FROM_EMAIL / RESEND_FROM_NAME)."
              : "Set RESEND_API_KEY, RESEND_FROM_EMAIL, RESEND_FROM_NAME, and EMAIL_PROVIDER=resend in Coolify, then redeploy. SMTP/ZeptoMail is not used."}
          </p>
        </div>
        <AdminSaveButton label={label}>{label}</AdminSaveButton>
        <AdminInlineFeedback state={state} />
      </form>
    </Card>
  );
}

function TelegramSettingsForm({
  settings,
  clickTotals,
}: {
  settings: PlatformSettingsValues;
  clickTotals: TelegramClickTotal[];
}) {
  const [state, action] = useFormState(saveTelegramSettings, initial);
  const { label } = useFormStateSaveUx(state, {
    successToast: "Telegram settings saved successfully.",
    idleLabel: "Save Changes",
  });
  const totalClicks = clickTotals.reduce((sum, row) => sum + row.clicks, 0);

  return (
    <Card>
      <CardHeader
        title="Telegram student group"
        description="Join buttons on the dashboard, inside courses and lessons, and in access emails. Each course can have its own link in Course settings, Advanced, Community. The course link wins. This platform link is only a fallback."
      />
      <form action={action} className="space-y-4">
        <div>
          <Label htmlFor="telegram_group_url">Platform Telegram invite link (fallback)</Label>
          <Input
            id="telegram_group_url"
            name="telegram_group_url"
            defaultValue={settings.telegram_group_url ?? ""}
            placeholder="https://t.me/+your_invite"
          />
          <p className="mt-1 text-xs text-muted">
            Leave empty to use only per-course links. Courses with no link and no
            fallback show no banner.
          </p>
        </div>
        <label className="flex min-h-[44px] items-center gap-3 text-sm font-medium">
          <input
            type="checkbox"
            name="telegram_banners_enabled"
            defaultChecked={settings.telegram_banners_enabled}
            className="h-5 w-5"
          />
          Show Telegram join banners, cards, reminders, and email buttons
        </label>
        <AdminSaveButton label={label}>{label}</AdminSaveButton>
        <AdminInlineFeedback state={state} />
      </form>
      <div className="mt-6 border-t border-border pt-4">
        <p className="text-sm font-semibold">
          Join button taps, last 30 days: {totalClicks}
        </p>
        {clickTotals.length === 0 ? (
          <p className="mt-1 text-xs text-muted">No taps recorded yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="text-xs uppercase text-muted">
                  <th className="py-1 pr-3 font-medium">Day</th>
                  <th className="py-1 pr-3 font-medium">Course</th>
                  <th className="py-1 font-medium">Taps</th>
                </tr>
              </thead>
              <tbody>
                {clickTotals.slice(0, 30).map((row) => (
                  <tr key={`${row.courseId ?? "none"}-${row.day}`} className="border-t border-border">
                    <td className="py-1.5 pr-3 tabular-nums">{row.day}</td>
                    <td className="py-1.5 pr-3">{row.courseTitle}</td>
                    <td className="py-1.5 tabular-nums">{row.clicks}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}

export function SettingsForms({
  settings,
  categories,
  youtubeConfigured,
  deepseekConfigured,
  paystackConfigured,
  serviceRoleConfigured,
  emailConfigured,
  telegramClickTotals,
}: {
  settings: PlatformSettingsValues;
  telegramClickTotals?: TelegramClickTotal[];
  categories: CategoryMapping[];
  youtubeConfigured: boolean;
  deepseekConfigured: boolean;
  paystackConfigured: boolean;
  serviceRoleConfigured: boolean;
  emailConfigured: boolean;
}) {
  return (
    <div className="space-y-6">
      <PlatformSettingsForm settings={settings} />
      <EmailSettingsForm settings={settings} />
      <TelegramSettingsForm settings={settings} clickTotals={telegramClickTotals ?? []} />
      <IntegrationSettingsForm
        youtubeConfigured={youtubeConfigured}
        deepseekConfigured={deepseekConfigured}
        paystackConfigured={paystackConfigured}
        serviceRoleConfigured={serviceRoleConfigured}
        emailConfigured={emailConfigured}
      />
      <CertificateTemplateSettings
        categories={categories}
        globalDefaultTemplateKey={
          normalizeCertificateTemplateKey(settings.default_certificate_template_key) ??
          DEFAULT_CERTIFICATE_TEMPLATE_KEY
        }
      />
    </div>
  );
}
