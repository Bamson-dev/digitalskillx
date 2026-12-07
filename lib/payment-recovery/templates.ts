/**
 * Recovery email templates. Pure HTML strings with inline styles for Gmail and mobile.
 * Brand matches lib/email/templates.ts (red #dc2626, slate text, white card).
 */
import { RECOVERY_BUSINESS, formatNaira, whatsappLink } from "./config";

export type RecoveryStep =
  | "initial"
  | "followup_3h"
  | "help_12h"
  | "reminder_24h"
  | "reminder_48h"
  | "reminder_72h"
  | "reminder_96h"
  | "reminder_120h"
  | "reminder_144h"
  | "reminder_168h"
  | "reminder_192h"
  | "reminder_216h"
  | "reminder_240h"
  | "reminder_264h"
  | "final_288h"
  | "manual"
  | "final_120h" // legacy value from the old seven-email sequence
  | "final_48h"; // legacy value from the old three-email sequence

export type RecoveryEmailInput = {
  step: RecoveryStep;
  firstName: string | null;
  productTitle: string;
  amountKobo: number;
  bankReference: string;
  retryUrl: string;
  optOutUrl: string;
  reason: "failed" | "abandoned";
  /** Real course description from the database. Never invented. No longer
   * rendered (the fifteen-step copy does not use it); kept on the input so
   * existing callers do not change shape. */
  productSummary?: string | null;
};

const BRAND = "#dc2626";

function esc(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function firstNameFrom(fullName: string | null | undefined) {
  const first = (fullName ?? "").trim().split(/\s+/)[0] ?? "";
  if (!first || first.length > 40 || /[@\d]/.test(first)) return null;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

export function recoverySubject(step: RecoveryStep, productTitle: string, amount?: string) {
  switch (step) {
    case "followup_3h":
      return "Try a different payment method";
    case "help_12h":
      return `Here is what is waiting for you inside ${productTitle}`;
    case "reminder_24h":
      return "Stop paying for bad ad results";
    case "reminder_48h":
      return "You do not need to be technical for this";
    case "reminder_72h":
      return "Chidera spent less than $2 and sold a $142 course";
    case "reminder_96h":
      return "Full refund if it does not work. No questions.";
    case "reminder_120h":
      return "What your life looks like when ads run themselves";
    case "reminder_144h":
      return "Bimpe made over $645 in two days";
    case "reminder_168h":
      return "What is stopping you?";
    case "reminder_192h":
      return "You are still doing manually what AI can do automatically";
    case "reminder_216h":
      return "This price closes tonight at midnight";
    case "reminder_240h":
      return "Midnight is hours away";
    case "reminder_264h":
      return `Last hours at ${amount ?? ""}`.trim();
    case "final_288h":
      return "Last reminder — price changes tonight";
    case "final_120h":
    case "final_48h":
      return `Last reminder about your ${productTitle} checkout`;
    default:
      return `Your ${productTitle} payment is not complete`;
  }
}

/** Sales-closing copy for the fifteen-step sequence, exactly as approved by
 * the owner. One different purpose per email. */
function intro(input: RecoveryEmailInput, product: string, amount: string) {
  const bank = `(${RECOVERY_BUSINESS.bankAccountNumber}, ${RECOVERY_BUSINESS.bankAccountName})`;
  switch (input.step) {
    case "followup_3h":
      return `If your card failed, you have two other options. Pay with bank transfer or USSD directly on Paystack, or transfer ${amount} to our OPay account ${bank} and send us the receipt on WhatsApp. We will activate your access within the hour. Your spot for <strong>${product}</strong> is still open.`;
    case "help_12h":
      return `Inside <strong>${product}</strong> you get a 9-module AI ads system that runs and optimises your Facebook campaigns for you. Done-for-you templates. An AI agent setup that works while you sleep. No guesswork. No hiring someone. No logging into Ads Manager every day stressing yourself. Your spot is still open at ${amount}. Complete payment below or transfer directly to our OPay account.`;
    case "reminder_24h":
      return `Every naira you spend on Facebook ads without an AI optimisation system is money you are leaving on the table. Wrong audience. Wrong budget. Wrong timing. <strong>${product}</strong> fixes all of that. You get the exact system, the exact agent setup, and the exact templates. No guesswork. No stress. Your order is still open at ${amount}. But the price goes up tonight at midnight. After that, this order link closes at the current price.`;
    case "reminder_48h":
      return `A lot of people assume an AI ads system is complicated. It is not. <strong>${product}</strong> gives you everything pre-built: the agent prompts, the campaign structure, the budget rules, the scaling triggers. You plug it in and it runs. If anything is unclear, you can reach us on WhatsApp and we will walk you through it. 14-day refund if it does not work for you. No questions. Complete payment below at ${amount}.`;
    case "reminder_72h":
      return `Chidera used less than $2 in ad spend to sell a course worth about $142. That is what happens when the targeting and the setup are right, instead of guessed. <strong>${product}</strong> gives you that same setup, running and optimising itself. You do not pay for bad results when the system is built correctly from the start. Your order is still open at ${amount}.`;
    case "reminder_96h":
      return `Here is the deal. If you go through <strong>${product}</strong> and it does not help you run better ads with AI, reply to this email and ask for a refund. No forms, no lengthy process, no chasing. You get your ${amount} back. You either get results or you get your money back. That is the only way this makes sense to offer. Complete payment below.`;
    case "reminder_120h":
      return `Right now you are either managing ads manually every day, paying someone else to do it, or not running ads at all because it is too stressful. <strong>${product}</strong> gives you a different option. An AI agent that monitors your campaigns, adjusts budgets, tests audiences, and scales what is working, without you logging in every day. You get your time back. Your results compound. Complete payment below at ${amount} or pay directly to our OPay account.`;
    case "reminder_144h":
      return `Bimpe ran her ads and made over $645 in sales within two days of setting up. Not after months of testing. Two days. That is what a working system does when it is set up properly from the start. Your order is still open at ${amount}. Complete payment below or transfer directly to our OPay account.`;
    case "reminder_168h":
      return `If you are still on the fence about <strong>${product}</strong>, reply to this email and tell me what is stopping you. Is it the payment method? Is it a question about the content? Is it timing? I read these replies personally and I will respond. Your order is still open at ${amount}.`;
    case "reminder_192h":
      return `Every month you manage ads yourself or pay someone to do it, you are paying for slow decisions and human error. An AI agent makes those decisions in real time, 24 hours a day, with no salary and no excuses. <strong>${product}</strong> shows you how to set it up once and let it run. Complete payment below at ${amount} or pay directly to our OPay account.`;
    case "reminder_216h":
      return `The current price of <strong>${product}</strong> at ${amount} closes tonight at midnight. After that, the price moves to 49,999 and this order link stops working at the current rate. If you want access at ${amount}, you need to complete payment before midnight tonight. Use the button below or pay directly to our OPay account right now.`;
    case "reminder_240h":
      return `The price on <strong>${product}</strong> moves from ${amount} to 49,999 tonight at midnight. This is not a fake countdown. When midnight hits, this link closes at the current price permanently. If you have been waiting for the right moment, this is it. Complete payment now.`;
    case "reminder_264h":
      return `You have hours left to get <strong>${product}</strong> at ${amount} before the price becomes 49,999. After midnight tonight, this order link stops working at the current price. Complete payment below or transfer directly to our OPay account and send us your receipt on WhatsApp. We will activate your access within the hour.`;
    case "final_288h":
      return `This is the last automated message about your <strong>${product}</strong> order. The price moves to 49,999 tonight at midnight. After that, ${amount} is gone permanently. If you still want access at the current price, complete payment below right now or transfer directly to our OPay account ${bank} and send your receipt to us on WhatsApp. We will activate your access within the hour. After midnight, this closes.`;
    case "final_120h":
    case "final_48h":
      return `This is the last automated reminder about your <strong>${product}</strong> order (${amount}). We will not send more reminders for this order. If you still want the course, use the secure Paystack link below or message us on WhatsApp for help.`;
    default: {
      if (input.reason === "failed") {
        return `You recently tried to buy <strong>${product}</strong> on DigitalSkillX, but the payment did not go through. Your spot is still open. Use the button below to try again, or pay directly to our OPay account and send us your receipt on WhatsApp.`;
      }
      return `You started a checkout for <strong>${product}</strong> but we could not confirm your payment. Your spot is still open. Use the button below to complete payment, or pay directly to our OPay account and send us your receipt on WhatsApp.`;
    }
  }
}

/**
 * Student result screenshots, hosted by the app itself under
 * public/images/recovery/ so they load reliably inside emails. These are the
 * real testimonial images from the AI Ads sales page. Chidera has no image —
 * his step stays text-only.
 */
const RESULT_IMAGE_BASE = "https://www.digitalskillx.com/images/recovery";
const RESULT_IMAGES = {
  bimpe: { src: `${RESULT_IMAGE_BASE}/bimpe-result.jpg`, alt: "Bimpe's result" },
  emkay: { src: `${RESULT_IMAGE_BASE}/emkay-result.jpg`, alt: "Emkay's result" },
  divine: { src: `${RESULT_IMAGE_BASE}/divine-result.jpg`, alt: "Divine's result" },
  fiance: { src: `${RESULT_IMAGE_BASE}/fiance-result.jpg`, alt: "Fiancé student's result" },
} as const;

function imageBlock(images: Array<{ src: string; alt: string }>) {
  if (!images.length) return "";
  const tags = images
    .map(
      (i) =>
        `<img src="${i.src}" alt="${esc(i.alt)}" style="display:block;max-width:100%;height:auto;border-radius:10px;margin:0 0 12px"/>`,
    )
    .join("");
  return `<div style="margin:16px 0 4px">${tags}</div>`;
}

/** Extra result-image block rendered after the opening paragraph, per step. */
function stepImages(input: RecoveryEmailInput) {
  switch (input.step) {
    case "help_12h":
      return imageBlock([RESULT_IMAGES.bimpe, RESULT_IMAGES.emkay, RESULT_IMAGES.divine, RESULT_IMAGES.fiance]);
    case "reminder_144h":
      return imageBlock([RESULT_IMAGES.bimpe]);
    default:
      return "";
  }
}

function button(href: string, label: string, color: string) {
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:16px 0 8px"><tr><td style="border-radius:8px;background:${color}"><a href="${esc(href)}" style="display:inline-block;padding:14px 26px;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:8px;font-family:Arial,Helvetica,sans-serif">${label}</a></td></tr></table>`;
}

function section(title: string, body: string) {
  return `<div style="margin:24px 0 0;padding:20px;border:1px solid #e2e8f0;border-radius:10px;background:#ffffff">
<p style="margin:0 0 8px;font-size:13px;font-weight:bold;letter-spacing:0.04em;color:${BRAND}">${title}</p>${body}</div>`;
}

const P = 'style="margin:0 0 12px;font-size:15px;line-height:1.7;color:#334155"';

export function renderRecoveryEmail(input: RecoveryEmailInput) {
  const product = esc(input.productTitle);
  const amount = formatNaira(input.amountKobo);
  const wa = whatsappLink({
    productTitle: input.productTitle,
    amountKobo: input.amountKobo,
    bankReference: input.bankReference,
  });
  const greeting = input.firstName ? `Hello ${esc(input.firstName)},` : "Hello,";
  const subject = recoverySubject(input.step, input.productTitle, amount);

  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<div style="max-width:600px;margin:0 auto;padding:24px 14px">
<p style="margin:0 0 16px;font-size:20px;font-weight:bold;color:${BRAND}">DigitalSkillX</p>
<div style="background:#ffffff;border-radius:12px;padding:28px 22px;border:1px solid #e2e8f0">
<p ${P}>${greeting}</p>
<p ${P}>${intro(input, product, amount)}</p>
${stepImages(input)}
<table role="presentation" style="width:100%;margin:8px 0 4px;border-collapse:collapse;background:#f8fafc;border-radius:8px">
<tr><td style="padding:12px 14px;font-size:14px;color:#64748b">Product</td><td style="padding:12px 14px;font-size:15px;font-weight:bold;color:#0f172a;text-align:right">${product}</td></tr>
<tr><td style="padding:0 14px 12px;font-size:14px;color:#64748b">Amount</td><td style="padding:0 14px 12px;font-size:15px;font-weight:bold;color:#0f172a;text-align:right">${amount}</td></tr>
</table>
${section(
  "PAY ONLINE",
  `<p ${P}>Click the button below. It opens a new, secure Paystack checkout for ${product} at ${amount}. You can pay with card, bank transfer or USSD on Paystack.</p>${button(input.retryUrl, "COMPLETE MY PAYMENT", BRAND)}`,
)}
${
  RECOVERY_BUSINESS.bankTransferEnabled
    ? section(
        "OR PAY DIRECTLY TO OUR ACCOUNT",
        `<p ${P}>If Paystack is giving you trouble, transfer ${amount} directly to:</p><p ${P}>Bank: ${RECOVERY_BUSINESS.bankName}<br/>Account Number: ${RECOVERY_BUSINESS.bankAccountNumber}<br/>Account Name: ${RECOVERY_BUSINESS.bankAccountName}</p><p ${P}>After paying, send your payment receipt and your email address to us on WhatsApp (${RECOVERY_BUSINESS.whatsappLocal}) and we will activate your access within the hour.</p>${button(wa, "SEND PAYMENT PROOF ON WHATSAPP", "#16a34a")}`,
      )
    : ""
}
${section(
  "NEED HELP? CONTACT US ON WHATSAPP",
  `<p ${P}>If anything is not clear, or your card keeps failing, chat with us on WhatsApp (${RECOVERY_BUSINESS.whatsappLocal}). We will help you finish your purchase.</p>${button(wa, "CHAT WITH US ON WHATSAPP", "#16a34a")}`,
)}
<p style="margin:24px 0 0;font-size:15px;line-height:1.7;color:#334155">Thank you for choosing DigitalSkillX.<br/>The DigitalSkillX Team</p>
</div>
<p style="font-size:12px;line-height:1.6;color:#94a3b8;text-align:center;margin:22px 0 0">You received this email because you started a purchase on DigitalSkillX.<br/><a href="${esc(input.optOutUrl)}" style="color:#94a3b8">Stop payment reminders for this order</a><br/>DigitalSkillX by Pdigital MarketStore Ltd · RC 8015428 · Lagos, Nigeria</p>
</div></body></html>`;

  return { subject, html };
}
