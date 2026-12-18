/**
 * Recovery email templates. The Nigerian scheduler sends only initial,
 * followup_3h and help_12h; older letters remain renderable for legacy rows.
 *
 * Each email is rendered as a plain personal letter: "Hey {firstName},"
 * greeting, the letter's paragraphs exactly as written, and Bamidele's
 * sign-off. The only additions are system necessities: the hidden
 * preheader (the document's preview text), the two-option payment block
 * rendered in place of every [checkout link] placeholder (pay online via
 * the per-order tokenised checkout link, or pay directly by OPay
 * transfer), and a small footer with the WhatsApp support link and the
 * opt-out link last. No product table, no team sign-off.
 */
import { whatsappLink } from "./config";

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
  paymentUrl: string;
  optOutUrl: string;
  reason: "failed" | "abandoned";
  /** Kept on the input so existing callers do not change shape; the
   * approved letters do not use a product summary. */
  productSummary?: string | null;
};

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

type Letter = {
  subject: string;
  preview: string;
  /** Body paragraphs, in document order. "[checkout link]" is replaced
   * with the per-order checkout link at render time. */
  paragraphs: string[];
  /** Sign-off line before "Bamidele" (Email 15 differs). */
  signOff: string;
  /** Parenthetical disclaimer printed after the sign-off, small and muted. */
  note?: string;
};

const SEE_YOU_INSIDE = "See you inside,";

/**
 * The fifteen letters, transcribed exactly from the approved document.
 * Step mapping (internal step name -> document email):
 * initial=1, followup_3h=2, help_12h=3, reminder_24h=4, reminder_48h=5,
 * reminder_72h=6, reminder_96h=7, reminder_120h=8, reminder_144h=9,
 * reminder_168h=10, reminder_192h=11, reminder_216h=12, reminder_240h=13,
 * reminder_264h=14, final_288h=15.
 */
const LETTERS: Record<string, Letter> = {
  initial: {
    subject: "You were one step away",
    preview: "Your AI ad agent is ready. Let me help you finish.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "You were right there.",
      "You read the whole thing. You saw what the AI can do. You felt that small lift in your chest, that quiet \"maybe this is the one.\" You clicked to join.",
      "And then something stopped you.",
      "Maybe your card did not go through. Maybe a child called your name. Maybe that tired voice in your head whispered, \"You have tried things before. What if this one also fails?\"",
      "I hear that voice. A lot of people carry it. It is the voice of every naira you have wasted on ads that brought likes and no sales. Every media buyer who collected your money and gave you excuses. Every night you sat in front of Ads Manager, lost, clicking buttons you did not understand while your money quietly disappeared.",
      "That voice is not lying to you about the past. But it is lying to you about this.",
      "Because this time, you are not the one running the ads. The AI is. It writes the ad. It builds the campaign. It launches it. It watches your numbers day and night and fixes what is not working, while you sleep.",
      "And if you come in today, I personally jump on a free 15-minute call with you and we set up your first ad together, live. Only 10 of those calls a day. When today's are gone, they are gone.",
      "You are not risking anything. Follow the steps, launch your campaign, and if you make no sales in 14 days, I refund your 14,999 in full.",
      "One small thing so nothing stops you this time. Pay with bank transfer. No card, no decline, instant access.",
      "Your spot is still open. Come and finish what you started: [checkout link]",
    ],
  },
  followup_3h: {
    subject: "Did your payment go through?",
    preview: "If your card failed, this is for you.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "I want to take one worry off your mind.",
      "You tried to join yesterday, and it did not complete. In my experience, nine times out of ten, it is not you. It is the card. Nigerian cards fail on online payments every single day. The bank blocks it, the OTP does not land, the network cuts. It has nothing to do with you or whether you deserve this.",
      "So do not read it as a sign to stop. Read it as a card problem with an easy fix.",
      "Pay with bank transfer instead. No card. No OTP wahala. No decline. You transfer, and your access opens the same moment.",
      "Everything is still waiting for you. The 9 modules. The 8 bonuses. Your certificate. And if you come in today, your free 15-minute live setup call with me is still on the table.",
      "Do not let a small card issue cost you the thing that could change how your business runs.",
      "Finish with bank transfer here: [checkout link]",
    ],
  },
  help_12h: {
    subject: "2,620 naira ad. 220,000 naira sale.",
    preview: "The same morning. Read this.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "Let me tell you about Chidera.",
      "Chidera reported running an ad that cost 2,620 naira. From that one ad, Chidera sold a 220,000 naira course. And the payment came in that same morning.",
      "Sit with that for a second.",
      "A small ad, less than the price of a plate of food for a family. A big sale. The same day the money left, far more money came back.",
      "Now think about how you have been running ads. Boost a post. Hope. Watch the likes come in and the sales stay away. That is not Chidera's story, because Chidera's ad was not boosted and hoped. It was set up properly, aimed at the right people, built to sell.",
      "That is the exact part you have been struggling with. And that is the exact part the AI now does for you. You tell it what you sell. It studies your product, writes the ad, picks the audience, builds the campaign, launches it, and keeps fixing it until it brings buyers.",
      "Chidera started. You started too. You just did not finish.",
      "Come back and finish here: [checkout link]",
      "P.S. Use bank transfer so nothing stops you this time. Access is instant. [checkout link]",
    ],
    note: "(Results depend on your product, offer, price, budget and market. Chidera's result is Chidera's. Yours is yours to build.)",
  },
  reminder_24h: {
    subject: "\"But will this work for MY business?\"",
    preview: "The honest answer, no hype.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "I know the real reason you have not come back.",
      "It is not the 14,999. You spend that on things that matter far less. It is the question sitting quietly in your chest.",
      "\"This sounds good. But will it work for MY own business?\"",
      "Let me answer you honestly, the way I would answer a friend.",
      "This works if you have something real to sell, and you are willing to reply to the people your ads bring. Online sellers. Business owners. Digital product sellers. Affiliate marketers. Real estate marketers. Coaches. People selling real things to real people.",
      "It does not matter that you are a beginner. It does not matter that Ads Manager has confused you before. The AI handles the exact part that made you give up: the targeting, the copy, the campaign setup, the daily watching and adjusting.",
      "You are not being asked to become an expert overnight. You are being asked to let a system that already knows how to do this, do it for you.",
      "And if it does not bring you sales after you follow the steps, you get your money back. So the only real risk is staying exactly where you are.",
      "Come and see for yourself: [checkout link]",
    ],
  },
  reminder_48h: {
    subject: "Stop paying people who do not deliver",
    preview: "Over 1 million naira in 2 days. Read how.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "Can I be blunt with you for a moment?",
      "If you have ever paid a media buyer, you know this pain. You send them your budget. They spend it. The sales do not come. And then the excuses start. \"The algorithm is still learning.\" \"Give it more time.\" \"We need to increase the budget.\" Some stop picking your calls. Some ask for your Facebook password and you never really know what they are doing inside your account.",
      "Every month, money leaves your hand, and at the end of it you still do not have the customers you paid for. That is not just lost money. That is the slow killing of your belief that ads can even work for you.",
      "Now let me show you the other side.",
      "Bimpe said it plain: \"Sales choke.\" Bimpe reported over 1 million naira in sales within two days. The wallet showed 1,026,014.50 available to withdraw.",
      "Not in a month. In two days.",
      "The difference was never that Bimpe is special. The difference was a proper setup instead of guesswork. And now that proper setup is handled by an AI that does not get tired, does not forget a setting, and does not give you excuses.",
      "Stop feeding people who do not deliver. Let the system work for you instead.",
      "Come in here: [checkout link]",
    ],
    note: "(These results come from my earlier ads training and ad work. Your results depend on your product, offer, price, budget and market.)",
  },
  reminder_72h: {
    subject: "The fear nobody talks about",
    preview: "Waking up to a restricted ad account.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "Let me name the fear you do not say out loud.",
      "You wake up. You reach for your phone. You open Ads Manager, and there it is. A red message. \"Your ad account has been restricted.\" Your ads are off. Your customers go quiet. And your competitors keep running like nothing happened.",
      "If you have felt that cold drop in your stomach, you are not alone. It is the fear that keeps many business owners from ever spending seriously on ads. One wrong move, and the thing you built can go dark overnight.",
      "Here is the truth most people do not know. Most restrictions are not bad luck. They follow patterns. A brand new account spending big on day one. A card that keeps failing. A password shared with a \"media buyer.\" One wrong word in an ad.",
      "That is why the Ad Account Protection System is inside this masterclass. It shows you the 9 real reasons accounts get restricted, the safe way to set up so Meta trusts you, how to warm a new account before you spend big, and exactly what to do if something still goes wrong.",
      "Nobody can promise Meta will never touch an account. But you can stop making the mistakes that cause most bans, and you can stop advertising in fear.",
      "Protect what you are building. Come in here: [checkout link]",
    ],
  },
  reminder_96h: {
    subject: "What waiting is really costing you",
    preview: "It is not nothing. It is customers.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "Let me ask you something gently.",
      "What has changed since the day you almost joined?",
      "If you are honest, probably not much. The same products are still sitting there. The same quiet days are still passing. The same wish, \"I need more customers,\" is still just a wish.",
      "That is what waiting really costs. Not the 14,999. The customers you could have reached in all these days. The orders that went to someone else because their ad was in front of the buyer and yours was not. The credit alerts you did not hear.",
      "Every day you wait, your competitor is learning, running, and collecting the buyers you both want. The market does not pause for anybody.",
      "I am not saying this to pressure you. I am saying it because I have watched too many good people stay stuck, not because they lacked ability, but because they kept waiting for a perfect moment that never comes.",
      "The moment is not perfect. It is just now. And now, the AI can start doing the hard part for you.",
      "Stop the waiting here: [checkout link]",
    ],
  },
  reminder_120h: {
    subject: "Over 74 million naira in 30 days",
    preview: "I recorded the dashboard. Watch.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "I want to show you what is actually possible when ads are set up the right way.",
      "One brand's Paystack dashboard, filtered to the last 30 days, showed 74,103,100 naira in revenue. Over 74 million naira. In one month.",
      "And here is one I love even more because of how clear it is. One campaign spent 1,683,605 naira on ads and generated 8,268,437 naira in sales. Put simply, for every 1,000 naira spent, that campaign brought back around 4,910 naira.",
      "My AI ad agent was the one that set up that campaign.",
      "I am not showing you these to make you feel small. I am showing you because I want you to see the ceiling is far higher than the little boosted posts you have been doing. The only thing standing between where you are and numbers like these is a proper setup, run and watched correctly, every day.",
      "That is what you are getting. Not theory. The same kind of system behind those results, handed to you, run by AI.",
      "Come and build your own number: [checkout link]",
    ],
    note: "(These are real results from real campaigns and ad work. Your results depend on your product, offer, price, budget and market. Your advertising budget is separate from the course fee.)",
  },
  reminder_144h: {
    subject: "I am giving you over 295,000 naira in bonuses",
    preview: "Free, when you join.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "I want you to see how much you are actually leaving on the table.",
      "The masterclass is 9 modules. But I did not stop there. I stacked 8 bonus systems on top, worth over 295,000 naira, free when you join. Each one removes a different headache:",
      "The AI Ad Agent Command Vault, worth 45,000. The exact commands I give my AI at every stage. Copy, fill in your details, send.",
      "The Hook and Angle Bank, worth 30,000. So you never stare at a blank screen wondering what to say.",
      "The Money-Saver Launch Checklist, worth 20,000. Tick every box before your money leaves your account.",
      "The 30-Day Profit Tracker, worth 25,000. Know your numbers and know exactly when to scale.",
      "The Ad Account Protection System, worth 75,000. Keep your account safe from the bans that kill businesses.",
      "The WhatsApp Closing Machine, worth 45,000. Word-for-word scripts that turn \"How much?\" into \"I have sent the money.\"",
      "The Irresistible Offer Builder, worth 35,000. Turn your ordinary product into an offer people feel stupid saying no to.",
      "The Nigerian Money Calendar, worth 25,000. Know exactly when Nigerians are ready to spend, and be there first.",
      "All of that, free, on top of the training. And you still have not come in to collect it.",
      "Collect everything here: [checkout link]",
    ],
  },
  reminder_168h: {
    subject: "Become the person people ask, \"Who runs your ads?\"",
    preview: "And you will say, AI.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "Picture something with me.",
      "A few weeks from now, your ads are running. Orders are coming. And one by one, people in your WhatsApp groups start sliding into your DM with the same quiet question: \"Abeg, who runs your ads?\"",
      "And you smile, because you know the answer is you, with your AI doing the heavy lifting.",
      "That is not a dream. That is what happens to people who learn this. Emkay, a Facebook ads practitioner, put it simply after seeing the work: \"That guy Sabi this thing well well.\" Divine called the course mind-blowing and recommended it to business owners, real estate marketers and affiliate marketers.",
      "And there is more here than pride. When you finish the 9 modules, you get the AI Ads Automation Practitioner Certificate, with your name on it, a unique ID and a QR code anyone can scan to confirm it is real.",
      "That certificate is not decoration. It is proof you can do what most people around you cannot. Show it when you pitch business owners who need their ads run. Put it on your WhatsApp status, your Instagram, your LinkedIn, your Upwork. Charge more, because people trust and pay a certified practitioner faster.",
      "You could run your own ads and also get paid to run other people's. This is where that starts.",
      "Begin here: [checkout link]",
    ],
    note: "(Testimonials are from real students. Your results depend on your effort, product and market.)",
  },
  reminder_192h: {
    subject: "If it does not work, you do not pay",
    preview: "I am putting the risk on me.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "I have been doing all the talking. Now let me do something instead.",
      "Let me take the risk off you and put it on myself.",
      "Here is my 14-day \"Sales or Your Money Back\" guarantee, plain and simple. Go through the training. Set up your AI Ad Agent. Launch your campaign using the exact steps I teach. If you do all of that and make no sales within 14 days of launching, message me on WhatsApp with your payment details and proof that you followed the steps, and I refund your full 14,999.",
      "Read that again. You either make sales after putting the system to work, or you get your course payment back.",
      "I can only offer that because I have seen what this does when people actually use it. I am not afraid of your refund. I am more afraid for you if you keep standing outside, watching, while your business stays exactly where it is.",
      "So there is truly nothing to lose here, except the fear that has been holding you back.",
      "Step in. The risk is mine: [checkout link]",
    ],
    note: "(The guarantee covers the 14,999 course payment. Your Meta advertising budget is separate.)",
  },
  reminder_216h: {
    subject: "Your last questions, answered",
    preview: "No dodging. Straight answers.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "Let me clear the last few things standing between you and this, honestly.",
      "\"Do I need to know how to run Facebook ads?\" No. The AI handles the ad work. You just need your product, your budget and what you want to achieve.",
      "\"Will it actually create and launch my campaigns?\" Yes. You learn to get it to write the copy, design the creative, build the campaign and publish it through your own Meta account.",
      "\"Will it spend more than I want?\" No. You set your daily budget and a maximum, and you set a spending limit inside Meta as a second lock. The Command Vault and the Launch Checklist show you exactly how.",
      "\"Can this get my account banned?\" Most bans come from avoidable mistakes. The Ad Account Protection System shows you how to avoid them and what to do if something goes wrong.",
      "\"Do I still need a media buyer?\" For the routine ad work, no. Your AI agent builds, launches, watches and adjusts for you.",
      "\"What if I follow everything and still make no sales?\" Then the guarantee covers you. Full refund of your 14,999.",
      "No more hiding places for that doubt. Just the next step.",
      "Take it here: [checkout link]",
    ],
  },
  reminder_240h: {
    subject: "520,000 naira of value for 14,999",
    preview: "Let me lay out the full math.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "Let me put everything on the table so you can see it plainly, in naira.",
      "The 9 training modules, valued at 195,000. The AI Ad Agent Command Vault, 45,000. The Hook and Angle Bank, 30,000. The Money-Saver Launch Checklist, 20,000. The 30-Day Profit Tracker, 25,000. The Ad Account Protection System, 75,000. The WhatsApp Closing Machine, 45,000. The Irresistible Offer Builder, 35,000. The Nigerian Money Calendar, 25,000. Your Practitioner Certificate, 25,000. Lifetime access and WhatsApp support, included.",
      "Add it all up and it comes to 520,000 naira in value.",
      "You are not paying 520,000. You are not paying 50,000. You are not even paying 30,000.",
      "Your one-time payment today is 14,999. You save 505,001.",
      "And now compare that one-time 14,999 with what a media buyer charges you every single month, before you even fund the ads. One is a cost that repeats forever. The other is a system you own, that keeps working month after month, with no salary and no excuses.",
      "This is not a close call. It only feels like one because you have not clicked yet.",
      "Click now: [checkout link]",
    ],
  },
  reminder_264h: {
    subject: "I do not want you to look back and wonder",
    preview: "One honest final word.",
    signOff: SEE_YOU_INSIDE,
    paragraphs: [
      "This is one of my last emails to you about this, so let me speak from the heart.",
      "I have sent you proof. Chidera's same-morning sale. Bimpe's million in two days. A campaign that turned 1.6 million into 8.2 million. I have handed you 8 bonuses, a certificate, and a guarantee that puts all the risk on me.",
      "I have done my part. What is left is the one thing only you can do. Decide.",
      "I know how this goes if you do not. The emails stop. Life moves on. And months from now, you are still boosting posts, still paying people who do not deliver, still wondering why it never clicks for you, while someone with less talent than you but more courage is quietly collecting the customers.",
      "I do not want that for you. I really do not.",
      "You have a product. You have a business worth growing. And for the first time, you do not have to master ads yourself to make them work. The AI does the hard part. You just have to say yes.",
      "Do not let this be another \"what if\" you carry.",
      "Say yes here: [checkout link]",
    ],
  },
  final_288h: {
    subject: "Should I close your file?",
    preview: "Last one from me.",
    signOff: "See you inside, I hope,",
    paragraphs: [
      "This is the last email I will send you about the masterclass.",
      "I do not like crowding anyone's inbox, and I respect your decision either way. If this is not for you right now, that is okay. You will not hear from me on this again.",
      "But before I close your file, I want to leave the door open one final time.",
      "Everything is still here. The 9 modules. The 8 bonuses worth over 295,000. The certificate. Lifetime access. The 14-day guarantee that means you only keep it if it works for you. And the AI that does the ad work you have been dreading, for you.",
      "All of it, for a one-time 14,999. Pay with bank transfer and your access opens instantly.",
      "If something in you has been quietly saying \"I should really do this,\" listen to that voice this one last time. It is usually the honest one.",
      "Here is the door, open: [checkout link]",
      "Either way, I wish you and your business well.",
    ],
  },
};

function letterFor(step: RecoveryStep): Letter {
  if (step === "manual") return LETTERS.initial;
  if (step === "final_120h" || step === "final_48h") return LETTERS.final_288h;
  return LETTERS[step] ?? LETTERS.initial;
}

export function recoverySubject(step: RecoveryStep, _productTitle?: string, _amount?: string) {
  return letterFor(step).subject;
}

export function recoveryPreview(step: RecoveryStep) {
  return letterFor(step).preview;
}

const P = 'style="margin:0 0 14px;font-size:15px;line-height:1.7;color:#1e293b"';
const LINK = 'style="color:#dc2626;font-weight:bold"';

type PaymentContext = {
  paymentUrl: string;
};

/**
 * The payment section shown wherever a letter asks for the payment: one
 * paragraph linking to the WordPress recovery payment page, where the
 * buyer can pay online or by direct transfer — no login, no account
 * check, no enrolled-email logic. The WhatsApp action lives on that
 * page; the footer below keeps its own WhatsApp line.
 */
function paymentSection(ctx: PaymentContext) {
  return `<p ${P}>Finish your payment here: <a href="${esc(ctx.paymentUrl)}" ${LINK}>complete your payment here</a>. You can pay online by card, bank transfer, OPay or USSD, or send a direct transfer to my OPay and WhatsApp me your receipt.</p>`;
}

function renderParagraph(text: string, ctx: PaymentContext) {
  if (!text.includes("[checkout link]")) return `<p ${P}>${esc(text)}</p>`;
  const parts = text.split("[checkout link]");
  const out: string[] = [];
  parts.forEach((part, i) => {
    if (part) out.push(`<p ${P}>${esc(part)}</p>`);
    if (i < parts.length - 1) out.push(paymentSection(ctx));
  });
  return out.join("\n");
}

export function renderRecoveryEmail(input: RecoveryEmailInput) {
  const letter = letterFor(input.step);
  const subject = letter.subject.replace("{first_name}", input.firstName ?? "Hi there");
  const preview = letter.preview;
  const wa = whatsappLink({
    productTitle: input.productTitle,
    amountKobo: input.amountKobo,
    bankReference: input.bankReference,
  });
  const greeting = input.firstName ? `Hi ${esc(input.firstName)},` : "Hi there,";

  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;visibility:hidden;opacity:0">${esc(preview)}</div>
<div style="max-width:600px;margin:0 auto;padding:28px 18px;background:#ffffff">
<p ${P}>${greeting}</p>
${letter.paragraphs.map((p) => renderParagraph(p.replaceAll("{product_name}", input.productTitle).replaceAll("{price}", "₦" + Math.round(input.amountKobo/100).toLocaleString("en-NG")), { paymentUrl: input.paymentUrl })).join("\n")}
<p ${P}>${esc(letter.signOff)}<br/>Bamidele</p>
${letter.note ? `<p style="margin:0 0 14px;font-size:12px;line-height:1.6;color:#94a3b8">${esc(letter.note)}</p>` : ""}
<div style="margin:26px 0 0;padding:16px 0 0;border-top:1px solid #e2e8f0;text-align:center">
<p style="margin:0 0 8px;font-size:13px;line-height:1.6"><a href="${esc(wa)}" style="color:#16a34a;font-weight:bold">Questions? Message me here</a></p>
<p style="margin:0;font-size:12px;line-height:1.6;color:#94a3b8">You received this email because you started a purchase on DigitalSkillX.<br/><a href="${esc(input.optOutUrl)}" style="color:#94a3b8">Stop payment reminders for this order</a></p>
</div>
</div></body></html>`;

  return { subject, preview, html };
}
LETTERS.initial = { subject: "{first_name}, did something go wrong?\nPreview: Your payment didn't go through. Here's how to finish in a minute.\nBody:\nHi {first_name},\n\nI noticed you started paying for {product_name} a little while ago, but the payment didn't go through.\n\nFirst, please don't worry. This happens to a lot of people, and most of the time it has nothing to do with you. Sometimes the bank declines the card for no clear reason. Sometimes the network drops right in the middle of the payment. Sometimes Verve cards act up, and sometimes the OTP simply never arrives.\n\nThe good news is that you can finish in less than a minute. When you open the payment page, you'll see 3 ways to pay. If your card gave you trouble, choose bank transfer and send the amount from your banking app, or choose USSD and pay with a short code from your phone. Both work even when cards are failing.\n\nHere's your payment link:\n{payment_link}\n\nAs soon as your payment goes through, you'll get an email with your login details, and you can start straight away. You won't have to wait for anyone to approve you or send you anything manually.\n\nAnd if something else stopped you, like a question you wanted answered first, or you weren't sure the payment would be safe, just reply to this email. I read my replies myself, and I'll help you sort it out.\n\nI'd hate for a network problem to be the reason you miss this.\n\nBamidele\n\nP.S. Your price is still {price}. Bank transfer and USSD are the fastest options if your card failed.\n\nEMAIL 2\nSubject: the real reason your ads aren't selling\nPreview: And what more than 190 people are doing about it.\nBody:\nHi {first_name},\n\nYesterday you were one step away from joining the AI Ads Automation Masterclass, so I want to tell you a little more about why I built it, and why I think it can change things for you.\n\nLet me guess how it has gone with ads so far. You've boosted a post or two. You spent \u20a65,000 here, \u20a610,000 there. You got some likes, a few comments asking \"how much?\", and maybe one or two messages. And then nothing. No real sales, and the money was gone.\n\nIf that sounds familiar, I want you to know it isn't your fault, and it doesn't mean ads don't work for your business. Nobody showed you how Facebook really decides who sees your ad, how to reach the people who actually buy, and how to write an ad that makes someone stop scrolling and pay.\n\nThat's what this course is about, and it's why I teach you to use AI to do the heavy work. AI helps you come up with the ideas, write the ad copy, create the visuals and find the right people, so you spend less time guessing and less money on ads that bring nothing.\n\nHere's what you get when you join:\n\nThe full AI Ads Automation Masterclass, step by step, with lifetime access, so you can go back to any lesson whenever you need it.\n\nA bonus lesson on how to create multiple Facebook Pages without buying any, so one restricted Page never stops your ads.\n\nA free 15-minute setup call to help you get started properly.\n\nAccess to our student group, where you can ask questions and see what others are doing.\n\nA certificate when you finish, issued by Pdigital Marketstore Ltd.\n\nMore than 190 people have already joined. On the page, you'll also see proof of over \u20a674 million generated for a brand using AI. That's the kind of result that comes from running ads properly, with the right people seeing the right message.\n\nYou don't need to be good with technology, and you don't need a big budget to start. You need the right steps, and the course gives you those.\n\nYour spot is still open at {price}. You can pay with card, bank transfer or USSD here:\n{payment_link}\n\nThe moment you pay, your login arrives in your email and you can start today.\n\nBamidele\n\nP.S. If your payment failed yesterday because of your card, choose bank transfer or USSD this time. They work even when cards don't.\n\nEMAIL 3\nSubject: should I keep your spot?", preview: "An honest note before I stop emailing you about this.", paragraphs: ["This is my last email about the AI Ads Automation Masterclass, so I want to be honest with you and answer the questions that usually stop people at the last step.", "\"Will this work for my kind of business?\" If you sell anything people can buy, whether it's clothes, food, beauty products, gadgets, services, training or digital products, the course shows you how to reach the people who are most likely to pay for it.", "\"I'm not good with technology. Will I understand it?\" Yes. The lessons go step by step, and AI does a lot of the hard work for you. If you can use Facebook and WhatsApp, you can follow along.", "\"I don't have much money for ads.\" You don't need a big budget to start. In fact, the course helps you stop wasting money on boosted posts, so the money you do spend has a better chance of bringing buyers.", "\"What happens after I pay?\" You get an email with your login straight away. You open your dashboard, start the first lesson, and book your free 15-minute setup call.", "\"What if I get stuck?\" You're never on your own. You can ask questions in the student group, and you have your setup call to help you start properly.", "Now let me ask you something, gently. Think about where you'll be a month from now. If nothing changes, you'll still be boosting posts and hoping, or not running ads at all because you're scared of wasting money. Or you could be running ads that bring you real customers, with the confidence that comes from knowing what you're doing.", "The decision you make today decides which of those months you get.", "If you're ready, your spot is still here at {price}: [checkout link]", "If it's not the right time, that's completely fine. I won't email you about this again, and I wish you the very best with your business."], signOff: "" };
LETTERS.followup_3h = { subject: "the real reason your ads aren't selling\nPreview: And what more than 190 people are doing about it.\nBody:\nHi {first_name},\n\nYesterday you were one step away from joining the AI Ads Automation Masterclass, so I want to tell you a little more about why I built it, and why I think it can change things for you.\n\nLet me guess how it has gone with ads so far. You've boosted a post or two. You spent \u20a65,000 here, \u20a610,000 there. You got some likes, a few comments asking \"how much?\", and maybe one or two messages. And then nothing. No real sales, and the money was gone.\n\nIf that sounds familiar, I want you to know it isn't your fault, and it doesn't mean ads don't work for your business. Nobody showed you how Facebook really decides who sees your ad, how to reach the people who actually buy, and how to write an ad that makes someone stop scrolling and pay.\n\nThat's what this course is about, and it's why I teach you to use AI to do the heavy work. AI helps you come up with the ideas, write the ad copy, create the visuals and find the right people, so you spend less time guessing and less money on ads that bring nothing.\n\nHere's what you get when you join:\n\nThe full AI Ads Automation Masterclass, step by step, with lifetime access, so you can go back to any lesson whenever you need it.\n\nA bonus lesson on how to create multiple Facebook Pages without buying any, so one restricted Page never stops your ads.\n\nA free 15-minute setup call to help you get started properly.\n\nAccess to our student group, where you can ask questions and see what others are doing.\n\nA certificate when you finish, issued by Pdigital Marketstore Ltd.\n\nMore than 190 people have already joined. On the page, you'll also see proof of over \u20a674 million generated for a brand using AI. That's the kind of result that comes from running ads properly, with the right people seeing the right message.\n\nYou don't need to be good with technology, and you don't need a big budget to start. You need the right steps, and the course gives you those.\n\nYour spot is still open at {price}. You can pay with card, bank transfer or USSD here:\n{payment_link}\n\nThe moment you pay, your login arrives in your email and you can start today.\n\nBamidele\n\nP.S. If your payment failed yesterday because of your card, choose bank transfer or USSD this time. They work even when cards don't.\n\nEMAIL 3\nSubject: should I keep your spot?", preview: "An honest note before I stop emailing you about this.", paragraphs: ["This is my last email about the AI Ads Automation Masterclass, so I want to be honest with you and answer the questions that usually stop people at the last step.", "\"Will this work for my kind of business?\" If you sell anything people can buy, whether it's clothes, food, beauty products, gadgets, services, training or digital products, the course shows you how to reach the people who are most likely to pay for it.", "\"I'm not good with technology. Will I understand it?\" Yes. The lessons go step by step, and AI does a lot of the hard work for you. If you can use Facebook and WhatsApp, you can follow along.", "\"I don't have much money for ads.\" You don't need a big budget to start. In fact, the course helps you stop wasting money on boosted posts, so the money you do spend has a better chance of bringing buyers.", "\"What happens after I pay?\" You get an email with your login straight away. You open your dashboard, start the first lesson, and book your free 15-minute setup call.", "\"What if I get stuck?\" You're never on your own. You can ask questions in the student group, and you have your setup call to help you start properly.", "Now let me ask you something, gently. Think about where you'll be a month from now. If nothing changes, you'll still be boosting posts and hoping, or not running ads at all because you're scared of wasting money. Or you could be running ads that bring you real customers, with the confidence that comes from knowing what you're doing.", "The decision you make today decides which of those months you get.", "If you're ready, your spot is still here at {price}: [checkout link]", "If it's not the right time, that's completely fine. I won't email you about this again, and I wish you the very best with your business."], signOff: "" };
LETTERS.help_12h = { subject: "should I keep your spot?", preview: "An honest note before I stop emailing you about this.", paragraphs: ["This is my last email about the AI Ads Automation Masterclass, so I want to be honest with you and answer the questions that usually stop people at the last step.", "\"Will this work for my kind of business?\" If you sell anything people can buy, whether it's clothes, food, beauty products, gadgets, services, training or digital products, the course shows you how to reach the people who are most likely to pay for it.", "\"I'm not good with technology. Will I understand it?\" Yes. The lessons go step by step, and AI does a lot of the hard work for you. If you can use Facebook and WhatsApp, you can follow along.", "\"I don't have much money for ads.\" You don't need a big budget to start. In fact, the course helps you stop wasting money on boosted posts, so the money you do spend has a better chance of bringing buyers.", "\"What happens after I pay?\" You get an email with your login straight away. You open your dashboard, start the first lesson, and book your free 15-minute setup call.", "\"What if I get stuck?\" You're never on your own. You can ask questions in the student group, and you have your setup call to help you start properly.", "Now let me ask you something, gently. Think about where you'll be a month from now. If nothing changes, you'll still be boosting posts and hoping, or not running ads at all because you're scared of wasting money. Or you could be running ads that bring you real customers, with the confidence that comes from knowing what you're doing.", "The decision you make today decides which of those months you get.", "If you're ready, your spot is still here at {price}: [checkout link]", "If it's not the right time, that's completely fine. I won't email you about this again, and I wish you the very best with your business."], signOff: "" };
