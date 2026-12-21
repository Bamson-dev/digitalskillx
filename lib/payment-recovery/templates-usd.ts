/**
 * USD payment-recovery letters for the Bachs international funnel.
 *
 * Owner-approved 2026-12-10 (15-step cadence), subject to the final-phase
 * copy conversion: dollar prices, CTA to the Bachs payment link for the
 * product abandoned, no Nigerian payment methods or bank details.
 * Sending remains gated by BACHS_RECOVERY_SENDING_ENABLED (config.ts)
 * until activation. The Nigerian sequence is untouched by this file.
 *
 * Copy rules: no pidgin, no em dashes, contractions throughout, no
 * income promises or invented numbers. [product] and [price] are
 * substituted per group, so Masterclass ($19.99), Bundle ($24.98) and
 * Agency ($29.99) abandoners each see their own product and price.
 */
import type { RecoveryStep } from "./templates";

type Letter = { subject: string; preview: string; paragraphs: string[]; signOff: string };

const LETTERS: Record<string, Letter> = {
  initial: {
    subject: "Your payment didn't go through",
    preview: "Your spot is still open, and finishing takes about a minute.",
    signOff: "Talk soon,",
    paragraphs: [
      "I saw you started joining [product], but your payment didn't complete. That happens more often than you'd think, and it doesn't mean you've lost your place.",
      "Your access is still reserved at the same price: [price], one-time. There's no subscription and nothing hidden waiting for you later.",
      "You can pay by card or Mobile Money, whichever feels easier: [checkout link]",
      "Once your payment goes through, your login details will come straight to this email, and you can start right away.",
    ],
  },
  followup_3h: {
    subject: "Still thinking it over?",
    preview: "You're closer than you think. One step is all that's left.",
    signOff: "Talk soon,",
    paragraphs: [
      "You were one step away from joining [product], and I didn't want you to drift away without hearing from me.",
      "Inside, you'll learn how to use your AI ad agent to build ads that bring customers, even if you've never run an ad before. It's step by step, in simple English, and you won't be left guessing.",
      "It's still [price], one-time, with lifetime access: [checkout link]",
    ],
  },
  help_12h: {
    subject: "Did something go wrong at checkout?",
    preview: "Card or Mobile Money both work, so please don't give up yet.",
    signOff: "Talk soon,",
    paragraphs: [
      "If your card was declined or the page timed out, I'm sorry it gave you trouble. Please try again when you're ready. You can also pay with Mobile Money if that's easier for you.",
      "Your price hasn't changed: [price], one-time.",
      "Finish here: [checkout link]",
      "If you run into any problem at all, reply to this email and I'll help you myself.",
    ],
  },
  reminder_24h: {
    subject: "Your competitors are already running ads",
    preview: "Every day without ads is a day they reach your customers first.",
    signOff: "Talk soon,",
    paragraphs: [
      "While you're waiting, other businesses in your market are putting their products in front of your customers every single day. I don't say that to pressure you. I say it because I know how it feels to watch that happen.",
      "[product] shows you how to do the same, with your AI ad agent doing the heavy work on the copy, the targeting and the testing.",
      "Join for [price] here: [checkout link]",
    ],
  },
  reminder_48h: {
    subject: "You don't need a big budget to start",
    preview: "A small budget with smart ads beats a big budget spent blindly.",
    signOff: "Talk soon,",
    paragraphs: [
      "Many students start with a very small daily ad budget, and that's fine. The real skill isn't spending big. It's knowing what to say, who to show it to, and how to read the numbers without panicking.",
      "That's exactly what you'll learn, with your AI ad agent helping you at every step.",
      "One-time [price], lifetime access: [checkout link]",
    ],
  },
  reminder_72h: {
    subject: "Here's what you get inside",
    preview: "Practical lessons, bonuses, a certificate and lifetime access.",
    signOff: "Talk soon,",
    paragraphs: [
      "Inside [product] you'll find practical lessons you can follow at your own pace, the bonus pack, a certificate when you finish, and lifetime access so you're never rushed.",
      "There's also a 14-day guarantee. If it isn't for you, you're covered, and you won't have to argue with anyone about it.",
      "All of it for [price]: [checkout link]",
    ],
  },
  reminder_96h: {
    subject: "Boosting posts isn't advertising",
    preview: "There's a better way, and it isn't as hard as it looks.",
    signOff: "Talk soon,",
    paragraphs: [
      "Boosting a post and hoping is how most people waste money on ads. I've seen it again and again, and it breaks my heart a little every time.",
      "Real advertising is a system: the right message, the right audience and the right follow-up. [product] gives you that system, and your AI ad agent does most of the work for you.",
      "Start here for [price]: [checkout link]",
    ],
  },
  reminder_120h: {
    subject: "A week from now, where will you be?",
    preview: "Still guessing, or running your first real campaign?",
    signOff: "Talk soon,",
    paragraphs: [
      "A week from now, you could still be guessing and hoping something changes. Or you could be running your first proper campaign with a clear plan and a calmer mind.",
      "The only difference is one decision today, and I'd love to help you make it.",
      "Join [product] for [price]: [checkout link]",
    ],
  },
  reminder_144h: {
    subject: "Questions? I'm here",
    preview: "Reply and ask me anything. I read these myself.",
    signOff: "Talk soon,",
    paragraphs: [
      "If something is holding you back, please reply to this email and tell me. A payment problem, the timing, or not being sure it fits your business. Ask me directly and I'll give you an honest answer.",
      "If you're ready, your link is here: [checkout link] ([price], one-time).",
    ],
  },
  reminder_168h: {
    subject: "Your access is still reserved",
    preview: "Same price, same link, and your place is still open.",
    signOff: "Talk soon,",
    paragraphs: [
      "Your reserved access to [product] at [price] is still open, but I can't hold it forever.",
      "Card and Mobile Money both work, and your login details will arrive as soon as you've paid: [checkout link]",
    ],
  },
  reminder_192h: {
    subject: "The guarantee means the risk is mine",
    preview: "You get 14 days to decide after you're already inside.",
    signOff: "Talk soon,",
    paragraphs: [
      "You don't have to decide blind, and I wouldn't ask you to. Join, go through the lessons, and if within 14 days you feel it isn't for you, the guarantee covers you.",
      "The risk is on me. The upside is yours.",
      "Join for [price]: [checkout link]",
    ],
  },
  reminder_216h: {
    subject: "AI is changing advertising fast",
    preview: "Learn it now, while it's still an advantage for you.",
    signOff: "Talk soon,",
    paragraphs: [
      "Businesses that learn AI advertising now will have a serious advantage over those that wait. The tools are ready, and your AI ad agent is ready too. The only question is whether you'll use them.",
      "[product] shows you how, step by step, without the confusing language.",
      "[price], one-time: [checkout link]",
    ],
  },
  reminder_240h: {
    subject: "Almost time to close your file",
    preview: "I'll stop emailing soon, so I wanted to check in once more.",
    signOff: "Talk soon,",
    paragraphs: [
      "I've sent you a few reminders now, and I don't want to crowd your inbox. That's never been my style.",
      "If you still want in at [price], here's your link: [checkout link]",
    ],
  },
  reminder_264h: {
    subject: "One last look",
    preview: "Everything's still here, and your access opens right away.",
    signOff: "Talk soon,",
    paragraphs: [
      "Everything is still here for you: the practical lessons, the bonuses, the certificate, lifetime access and the 14-day guarantee.",
      "All for a one-time [price]. Pay by card or Mobile Money and your access opens right away: [checkout link]",
    ],
  },
  final_288h: {
    subject: "Should I close your file?",
    preview: "This is the last one from me, and I mean that kindly.",
    signOff: "See you inside, I hope,",
    paragraphs: [
      "This is the last email I'll send you about [product].",
      "If now isn't the right time, that's okay. You won't hear from me on this again, and there are no hard feelings.",
      "But if something in you says you should do this, please listen to it. Here's the door, open one final time: [checkout link]",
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
    const withPrice = text
      .replaceAll("[price]", price)
      .replaceAll("[product]", input.productTitle);
    if (!withPrice.includes("[checkout link]")) return `<p ${P}>${esc(withPrice)}</p>`;
    const parts = withPrice.split("[checkout link]");
    const out: string[] = [];
    parts.forEach((part, i) => {
      if (part.trim()) out.push(`<p ${P}>${esc(part.trim())}</p>`);
      if (i < parts.length - 1) {
        out.push(
          `<p ${P}>When you're ready, you can <a href="${esc(input.paymentUrl)}" ${LINK}>complete your payment here</a>. Card and Mobile Money both work.</p>`,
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
  return { subject: letter.subject, preview: letter.preview, html, text: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() };
}
