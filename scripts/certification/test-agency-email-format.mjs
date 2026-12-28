#!/usr/bin/env node
/**
 * Buyer-format guard for Agency emails (2026-12-28).
 * Agency Emails 18-35 were reformatted/Scheduled in Resend; 12-17 were
 * already sent unreformatted and are irreversible. Any future Agency
 * email rendered from lib/email/agency-emails-data.ts through
 * lib/email/format-letter.ts (see app/api/admin/agency-reformat) must
 * keep the buyer format: personal letter, no raw URL visible in the
 * HTML, centered #C00000 button "Join the AI Ad Agency Program",
 * dark-mode-proof explicit colours. Formatting only; copy unchanged.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { formatLetter } = await import("@/lib/email/format-letter");
const { AGENCY_EMAILS } = await import("@/lib/email/agency-emails-data");

// Single query param: formatLetter HTML-escapes & to &amp; in hrefs.
const LINK = "https://digitalskillx.com/agency/?a=AGENCY299";
const visibleText = (html) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

assert.ok(AGENCY_EMAILS.length > 0, "agency emails present");
for (const email of AGENCY_EMAILS) {
  // Source copy itself carries no raw URL; the link is the marker only.
  for (const p of email.paragraphs) {
    assert.doesNotMatch(p, /https?:\/\/|www\./i, `email ${email.n} raw URL in copy`);
  }
  const { html } = formatLetter({
    subject: email.subject,
    preview: email.preview,
    greeting: email.greeting ?? undefined,
    paragraphs: [...email.paragraphs],
    signOff: "",
    paymentUrl: LINK,
    buttonLabel: "Join the AI Ad Agency Program",
    footerHtml:
      '<p style="margin:26px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.6;color:#666666"><a href="{{{RESEND_UNSUBSCRIBE_URL}}}" style="color:#666666">Unsubscribe</a></p>',
  });
  const label = `email ${email.n}`;
  // Personal letter shell.
  assert.match(html, /max-width:600px;margin:0 auto/, label);
  assert.match(html, /font-size:17px;line-height:1\.6;color:#1A1A1A/, label);
  assert.ok(html.includes("Bamidele"), `${label} sign-off`);
  // No raw URL visible; link only behind button / "tap here".
  assert.doesNotMatch(visibleText(html), /https?:\/\/|www\./i, `${label} visible raw URL`);
  assert.ok(html.includes(`href="${LINK}"`), `${label} button href`);
  assert.match(html, />tap here<\/a>/, `${label} tap-here link`);
  // Centered #C00000 button with the exact Agency label.
  assert.match(
    html,
    /<table role="presentation" align="center"[^>]*style="margin:8px auto"><tr><td align="center" bgcolor="#C00000" style="background-color:#C00000;background-image:linear-gradient\(#C00000,#C00000\);[^"]*text-align:center">/,
    `${label} centered #C00000 button`,
  );
  assert.ok(
    html.includes('<span style="color:#ffffff">Join the AI Ad Agency Program</span>'),
    `${label} exact button label`,
  );
  // Dark-mode proof: scheme metas + explicit bg/text colours inline.
  assert.match(html, /<meta name="color-scheme" content="light dark">/, label);
  assert.match(html, /<meta name="supported-color-schemes" content="light dark">/, label);
  assert.match(html, /<body style="margin:0;background:#ffffff;[^"]*color:#1A1A1A">/, label);
  assert.match(html, /background:#ffffff;text-align:left/, label);
}

// The Agency caller must keep supplying the exact button label.
const route = await readFile(
  new URL("../../app/api/admin/agency-reformat/route.ts", import.meta.url),
  "utf8",
);
assert.ok(route.includes('buttonLabel: "Join the AI Ad Agency Program"'), "agency route label");
assert.ok(route.includes("formatLetter"), "agency route uses formatLetter");

console.log(`agency email format ok (${AGENCY_EMAILS.length} emails)`);
