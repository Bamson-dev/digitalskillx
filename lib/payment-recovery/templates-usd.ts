/**
 * USD payment-recovery letters for the Bachs international funnel.
 *
 * ⚠️ DRAFT — PENDING OWNER COPY APPROVAL. These letters adapt the
 * 15-step cadence/structure of the Nigerian sequence
 * (lib/payment-recovery/templates.ts) for dollar buyers: USD price,
 * CTA to the Bachs payment link, no OPay/bank-transfer block, no
 * WordPress recovery page. Sending is gated OFF by default
 * (BACHS_RECOVERY_SENDING_ENABLED, see config.ts) — ingestion,
 * verification, suppression and scheduling run, but no USD recovery
 * email sends until Bamidele approves this copy and flips the flag.
 * The Nigerian sequence is untouched by this file.
 */
import type { RecoveryStep } from "./templates";

type Letter = { subject: string; preview: string; paragraphs: string[]; signOff: string };

const LETTERS: Record<string, Letter> = {
  initial: {
    subject: "Your payment did not go through",
    preview: "Your spot is still open — finish in one minute.",
    signOff: "Talk soon,",
    paragraphs: [
      "I saw you started joining the AI Ads Automation Masterclass, but your payment did not complete.",
      "No wahala. It happens. Your access is still reserved at the same price: [price], one-time. No subscription, nothing hidden.",
      "You can pay by card or Mobile Money, whichever is easier for you: [checkout link]",
      "Once your payment goes through, your login details come straight to this email.",
    ],
  },
  followup_3h: {
    subject: "Still thinking it over?",
    preview: "One minute is all it takes to finish.",
    signOff: "Talk soon,",
    paragraphs: [
      "Quick one. Yesterday you were one step away from joining the masterclass.",
      "Inside, you learn how to use AI to build ads that bring customers, even if you have never run an ad before. Step by step, in simple English.",
      "It is still [price], one-time, with lifetime access: [checkout link]",
    ],
  },
  help_12h: {
    subject: "Did something go wrong at checkout?",
    preview: "Card or Mobile Money — both work.",
    signOff: "Talk soon,",
    paragraphs: [
      "If your card was declined or the page timed out, please try again. You can also pay with Mobile Money if that is easier.",
      "Your price has not changed: [price], one-time.",
      "Finish here: [checkout link]",
      "If you run into any problem, reply to this email and I will help you myself.",
    ],
  },
  reminder_24h: {
    subject: "Your competitors are already running ads",
    preview: "Every day without ads is a day they win your customers.",
    signOff: "Talk soon,",
    paragraphs: [
      "While you wait, other businesses in your market are putting their products in front of your customers every single day.",
      "The masterclass shows you how to do the same with AI doing the heavy work: the copy, the targeting, the testing.",
      "Join for [price] here: [checkout link]",
    ],
  },
  reminder_48h: {
    subject: "You do not need a big budget to start",
    preview: "Small budget, smart ads.",
    signOff: "Talk soon,",
    paragraphs: [
      "Many students start with a very small daily ad budget. The skill is not spending big. The skill is knowing what to say, who to show it to, and how to read the numbers.",
      "That is exactly what the masterclass teaches, with AI helping at every step.",
      "One-time [price], lifetime access: [checkout link]",
    ],
  },
  reminder_72h: {
    subject: "What you get inside",
    preview: "9 modules, bonuses, certificate, lifetime access.",
    signOff: "Talk soon,",
    paragraphs: [
      "Inside the masterclass: 9 practical modules, the bonus pack, a certificate when you finish, and lifetime access so you can learn at your own pace.",
      "And a 14-day guarantee. If it is not for you, you are covered.",
      "All of it for [price]: [checkout link]",
    ],
  },
  reminder_96h: {
    subject: "Boosting posts is not advertising",
    preview: "There is a better way, and AI makes it simple.",
    signOff: "Talk soon,",
    paragraphs: [
      "Boosting a post and hoping is how most people waste money on ads. Real advertising is a system: the right message, the right audience, the right follow-up.",
      "The masterclass gives you that system, and AI tools that do most of the work for you.",
      "Start here for [price]: [checkout link]",
    ],
  },
  reminder_120h: {
    subject: "A week from now, where will you be?",
    preview: "Same place, or running your first real campaign?",
    signOff: "Talk soon,",
    paragraphs: [
      "A week from now you can still be guessing, or you can be running your first proper campaign with a clear plan.",
      "The only difference is one decision today.",
      "Join the masterclass for [price]: [checkout link]",
    ],
  },
  reminder_144h: {
    subject: "Questions? I am here",
    preview: "Reply and ask me anything.",
    signOff: "Talk soon,",
    paragraphs: [
      "If something is holding you back, reply to this email and tell me. Payment problem, timing, not sure it fits your business — ask me directly.",
      "If you are ready, your link is here: [checkout link] ([price], one-time).",
    ],
  },
  reminder_168h: {
    subject: "Your access is still reserved",
    preview: "Same price, same link.",
    signOff: "Talk soon,",
    paragraphs: [
      "Your reserved access at [price] is still open, but I cannot hold it forever.",
      "Card and Mobile Money both work: [checkout link]",
    ],
  },
  reminder_192h: {
    subject: "The guarantee means the risk is mine",
    preview: "14 days to decide, after you are inside.",
    signOff: "Talk soon,",
    paragraphs: [
      "You do not have to decide blind. Join, go through the lessons, and if within 14 days you feel it is not for you, the guarantee covers you.",
      "The risk is on me. The upside is yours.",
      "Join for [price]: [checkout link]",
    ],
  },
  reminder_216h: {
    subject: "AI is changing advertising fast",
    preview: "Learn it now, while it is still an advantage.",
    signOff: "Talk soon,",
    paragraphs: [
      "Businesses that learn AI advertising now will have a serious advantage over those that wait. The tools are ready. The question is whether you will use them.",
      "The masterclass shows you how, step by step.",
      "[price], one-time: [checkout link]",
    ],
  },
  reminder_240h: {
    subject: "Almost time to close your file",
    preview: "I will stop emailing soon.",
    signOff: "Talk soon,",
    paragraphs: [
      "I have sent you a few reminders now, and I do not want to crowd your inbox.",
      "If you still want in at [price], here is your link: [checkout link]",
    ],
  },
  reminder_264h: {
    subject: "One last look",
    preview: "9 modules. Bonuses. Certificate. Guarantee.",
    signOff: "Talk soon,",
    paragraphs: [
      "Everything is still here: the 9 modules, the bonuses, the certificate, lifetime access, and the 14-day guarantee.",
      "All for a one-time [price]. Pay by card or Mobile Money and your access opens right away: [checkout link]",
    ],
  },
  final_288h: {
    subject: "Should I close your file?",
    preview: "Last one from me.",
    signOff: "See you inside, I hope,",
    paragraphs: [
      "This is the last email I will send you about the masterclass.",
      "If now is not the right time, that is okay. You will not hear from me on this again.",
      "But if something in you says you should do this, listen to it. Here is the door, open one final time: [checkout link]",
      "Either way, I wish you and your business well.",
    ],
  },
};

function letterFor(step: RecoveryStep): Letter {
  if (step === "manual") return LETTERS.initial;
  if (step === "final_120h" || step === "final_48h") return LETTERS.final_288h;
  return LETTERS[step] ?? LETTERS.initial;
}

function esc(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function formatUsd(amountMinor: number) {
  return `$${(amountMinor / 100).toFixed(2)}`;
}

const P = 'style="margin:0 0 14px;font-size:15px;line-height:1.7;color:#1e293b"';
const LINK = 'style="color:#dc2626;font-weight:bold"';

export function renderUsdRecoveryEmail(input: {
  step: RecoveryStep;
  firstName?: string | null;
  productTitle: string;
  amountMinor: number;
  paymentUrl: string;
  optOutUrl: string;
}) {
  const letter = letterFor(input.step);
  const price = formatUsd(input.amountMinor);
  const greeting = input.firstName ? `Hey ${esc(input.firstName)},` : "Hey there,";
  const renderParagraph = (text: string) => {
    const withPrice = text.replaceAll("[price]", price);
    if (!withPrice.includes("[checkout link]")) return `<p ${P}>${esc(withPrice)}</p>`;
    const parts = withPrice.split("[checkout link]");
    const out: string[] = [];
    parts.forEach((part, i) => {
      if (part.trim()) out.push(`<p ${P}>${esc(part.trim())}</p>`);
      if (i < parts.length - 1) {
        out.push(
          `<p ${P}>Finish your payment here: <a href="${esc(input.paymentUrl)}" ${LINK}>complete your payment here</a>. You can pay by card or Mobile Money.</p>`,
        );
      }
    });
    return out.join("\n");
  };
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>${esc(letter.subject)}</title></head>
<body style="margin:0;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;visibility:hidden;opacity:0">${esc(letter.preview)}</div>
<div style="max-width:600px;margin:0 auto;padding:28px 18px;background:#ffffff">
<p ${P}>${greeting}</p>
${letter.paragraphs.map(renderParagraph).join("\n")}
<p ${P}>${esc(letter.signOff)}<br/>Bamidele</p>
<div style="margin:26px 0 0;padding:16px 0 0;border-top:1px solid #e2e8f0;text-align:center">
<p style="margin:0;font-size:12px;line-height:1.6;color:#94a3b8">You received this email because you started a purchase on DigitalSkillX.<br/><a href="${esc(input.optOutUrl)}" style="color:#94a3b8">Stop payment reminders for this order</a></p>
</div>
</div></body></html>`;
  return { subject: letter.subject, preview: letter.preview, html };
}
