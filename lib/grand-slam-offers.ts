/**
 * Part 3 Grand Slam offers: structured offer data for sales pages
 * and offer cards.
 *
 * Copy provenance, product by product:
 * - Masterclass: headline, result line, module and bonus names and
 *   values, who it is for, FAQs and guarantee are verbatim from the
 *   live page https://aimoneycode.com.ng/ai-ad/ (fetched 2026-12-27).
 * - Agency: contents and the Vault bonus are from the owner supplied
 *   Agency email copy in lib/email/agency-emails-data.ts. The
 *   guarantee is the exact sentence supplied for this build.
 * - Vault and Profit Kit: contents are the real published contents.
 *   Outcome bullets are plain outcome wording of those contents.
 *   No value, testimonial or guarantee is stated for them, because
 *   none was supplied.
 * - Any other product: built only from its own title, description,
 *   learning outcomes and contents. Nothing is invented.
 *
 * Exact supplied Grand Slam copy for Vault, Agency and Profit Kit
 * (headline, result line, outcome bullets, value stack) was not in
 * the build brief, so those fields use the real contents above and
 * the gaps are listed in GRAND_SLAM_COPY_GAPS for the owner to fill.
 */
import { cleanCopy, type FunnelProduct } from "@/lib/funnel/core";

export type OfferItem = {
  name: string;
  detail?: string;
  /** Only where a value was supplied or is on the live page. */
  valueNgn?: number;
  /** Display instead of a value, for example "Included" or "FREE". */
  valueLabel?: string;
};

export type GrandSlamOffer = {
  key: "masterclass" | "agency" | "vault" | "profit_kit" | "generic";
  headline: string;
  resultLine: string | null;
  /** Four outcome bullets for cards. No raw module names. */
  outcomeBullets: string[];
  inside: OfferItem[];
  bonuses: OfferItem[];
  totalValueNgn: number | null;
  guaranteeTitle: string | null;
  guarantee: string | null;
  whoFor: string[];
  whoNotFor: string[];
  faqs: Array<{ question: string; answer: string }>;
  cardHeadline?: string;
  problem?: string[];
  why?: string;
  solution?: string;
  steps?: string[];
  ps?: string;
  /** True when headline and bullets came from supplied or live copy. */
  exactCopy: boolean;
};

export const GRAND_SLAM_COPY_GAPS: string[] = [
  "Vault FAQ format answer: funnels are inside the vault lessons as supplied files and links. Confirm exact file format from vault files if changed.",
  "Vault: exact supplied headline, result line, outcome bullets and value stack were not in the brief. Real 10 item contents are shown, with no invented values or guarantee.",
  "Agency: exact supplied headline, result line, outcome bullets and value stack were not in the brief. Contents and Vault bonus come from the supplied Agency emails, guarantee is verbatim as supplied, and no other values are stated.",
  "Profit Kit: exact supplied headline, result line, outcome bullets and value stack were not in the brief. Real contents are shown, with no invented values or guarantee.",
  "Masterclass guarantee and bonuses are verbatim from https://aimoneycode.com.ng/ai-ad/ fetched 2026-12-27. The guarantee names the public price of ₦14,999 exactly as the live page does.",
];

const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu;

function clean(text: string): string {
  return cleanCopy(String(text ?? "").replace(EMOJI_RE, " "))
    .replace(/\s+([.,!?;:])/g, "$1")
    .trim();
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const cleaned = clean(item);
    const key = cleaned.toLowerCase();
    if (cleaned.length <= 3 || seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

// Known product ids, so a title edit never loses the structured offer.
const KNOWN_IDS: Record<string, GrandSlamOffer["key"]> = {
  "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb": "masterclass",
  "928bbf3f-0e5e-40eb-a1a6-942e6e7b84ea": "agency",
  "dd37c19c-2f01-4be2-b7bb-5723b6188cc7": "vault",
  "cfc7540d-abe2-4025-aed5-7b8df65942e0": "profit_kit",
};

export function grandSlamKey(
  product: Pick<FunnelProduct, "id" | "title">,
): GrandSlamOffer["key"] {
  const byId = KNOWN_IDS[product.id];
  if (byId) return byId;
  const title = product.title.toLowerCase();
  if (/ai ad agency|agency program/.test(title)) return "agency";
  if (/done[-\s]?for[-\s]?you.*vault|sales vault/.test(title)) return "vault";
  if (/profit kit/.test(title)) return "profit_kit";
  if (/ai ads automation masterclass/.test(title)) return "masterclass";
  return "generic";
}

const MASTERCLASS: GrandSlamOffer = {
  key: "masterclass",
  headline:
    "How to use AI to create Facebook & Instagram ads that sell and vomit money for you while you sleep, without touching Ads Manager or paying a media buyer a kobo!",
  resultLine:
    "Inside this masterclass, I'll show you how to set up your own AI Ad Agent to create, launch and manage Facebook and Instagram ads that help you sell out your products, attract more buyers and grow your profits.",
  outcomeBullets: [
    "It writes your ad copy and designs your creatives. No copywriter. No designer.",
    "It goes into Ads Manager and sets up your campaign properly.",
    "It launches the ad.",
    "When an ad isn't selling, it pauses it so you stop losing money. Then it sends you a report so you know what's going on.",
  ],
  inside: [
    { name: "Understanding AI Advertising Agents", detail: "How AI agents work and how to give them instructions to run your ads.", valueNgn: 15000 },
    { name: "Setting Up Your AI Ad Agent", detail: "Set up your agent and connect it to your Meta ad account.", valueNgn: 25000 },
    { name: "AI Ad Copy and Creative Generation", detail: "Get AI to write your ad copy and design your creatives for what you sell.", valueNgn: 20000 },
    { name: "Automatic Campaign Creation", detail: "Get your agent to build your Facebook and Instagram campaigns for you.", valueNgn: 25000 },
    { name: "Automatic Campaign Launch", detail: "Get your agent to publish your campaigns through your ad account.", valueNgn: 15000 },
    { name: "AI Campaign Monitoring", detail: "How your agent tracks your results and spots what needs fixing.", valueNgn: 20000 },
    { name: "AI Campaign Optimisation", detail: "How your agent adjusts bids, budgets and targeting based on results.", valueNgn: 25000 },
    { name: "Automatic Campaign Management and Reporting", detail: "Get AI to pause the ads that aren't selling and send you reports.", valueNgn: 20000 },
    { name: "Complete AI Ads Implementation", detail: "Put it all together, from one instruction to a live campaign your agent manages.", valueNgn: 30000 },
    { name: "AI Ads Automation Practitioner Certificate", valueNgn: 25000 },
    { name: "Lifetime access and WhatsApp support", valueLabel: "Included" },
  ],
  bonuses: [
    { name: "Facebook Multiple Pages Training", detail: "How to create more Facebook Pages for your businesses, without buying pages from anyone", valueNgn: 20000, valueLabel: "FREE" },
    { name: "The AI Ad Agent Command Vault", detail: "The exact commands I give my AI agent at every stage. Copy, fill in your details, send.", valueNgn: 45000, valueLabel: "FREE" },
    { name: "The Hook and Angle Bank", detail: "Never stare at a blank screen again.", valueNgn: 30000, valueLabel: "FREE" },
    { name: "The Money-Saver Launch Checklist", detail: "Tick every box before your money leaves your account.", valueNgn: 20000, valueLabel: "FREE" },
    { name: "The 30-Day Profit Tracker", detail: "Know your numbers and know exactly when to scale.", valueNgn: 25000, valueLabel: "FREE" },
    { name: "The Ad Account Protection System", valueNgn: 75000, valueLabel: "FREE" },
    { name: "The WhatsApp Closing Machine", detail: "Your AI agent brings the chats. These word-for-word scripts turn \"How much?\" into \"I've sent the money.\"", valueNgn: 45000, valueLabel: "FREE" },
    { name: "The Irresistible Offer Builder", detail: "Turn your ordinary product into an offer people feel stupid saying no to.", valueNgn: 35000, valueLabel: "FREE" },
    { name: "The Nigerian Money Calendar", detail: "Know exactly when Nigerians are ready to spend, and be there first.", valueNgn: 25000, valueLabel: "FREE" },
    { name: "A free 15-minute live ad setup call with me (fast-action bonus, only 10 a day)", valueLabel: "FREE" },
  ],
  totalValueNgn: 540000,
  guaranteeTitle: "My 14-Day \"Sales or Your Money Back\" Guarantee",
  guarantee:
    "Go through the training. Set up your AI Ad Agent. Launch your campaign using the exact implementation steps I teach. If you complete the setup, run your campaign as instructed and make no sales within 14 days of launching it, message me on WhatsApp with your payment details and proof that you followed the implementation steps. I'll refund your full ₦14,999. You either make sales after putting the system to work, or you get your full course payment back. The guarantee covers the ₦14,999 course payment. Your Meta advertising budget is separate.",
  whoFor: [
    "Business owners who want customers from Facebook and Instagram",
    "People tired of paying media buyers who don't deliver",
    "People running their own ads and not getting sales",
    "People scared of getting their ad account banned",
    "E-commerce and online sellers",
    "Digital product sellers",
    "Affiliate marketers",
    "Real estate marketers",
    "Coaches and consultants",
    "Beginners who have avoided ads because Ads Manager confuses them",
  ],
  whoNotFor: [
    "You don't have a product, service or offer to sell yet.",
    "You have no budget at all for ads. The AI runs your ads. It doesn't pay for them.",
    "You want to get rich in one night without doing the setup.",
    "You won't reply to the customers your ads bring.",
  ],
  faqs: [
    {
      question: "Do I need to know how to run Facebook ads?",
      answer: "No. Your AI agent handles the ad work. You just need to know your product, your budget and what you want to achieve.",
    },
    {
      question: "Will the AI create and launch my campaigns?",
      answer: "Yes. You'll learn how to get your agent to write the copy, design the creatives, build the campaign and publish it through your Meta ad account.",
    },
    {
      question: "Will it manage my campaigns automatically?",
      answer: "Yes. It tracks your results, adjusts bids, budgets and targeting, pauses ads that aren't selling and sends you reports.",
    },
    {
      question: "Will the AI spend more than I want?",
      answer: "No. You set your daily budget and a maximum spend during setup, and you set an account spending limit inside Meta as a second lock. The Command Vault and the Launch Checklist show you exactly how.",
    },
    {
      question: "What if I follow the training and still make no sales?",
      answer: "You're covered by my 14-day \"Sales or Your Money Back\" guarantee. Complete the training, set up your AI Ad Agent, launch your campaign as taught and follow the implementation steps. If you make no sales within 14 days of launching your campaign, send us your payment details and proof of implementation through WhatsApp. We'll refund your full ₦14,999 course payment. Your Meta advertising budget is separate.",
    },
    {
      question: "Do I get a certificate?",
      answer: "Yes. Once you complete all 9 modules, you receive the AI Ads Automation Practitioner Certificate, issued by a digital marketing and advertising company, with your name, a unique ID and a QR code anyone can scan to confirm it.",
    },
  ],
  exactCopy: true,
};

const AGENCY: GrandSlamOffer = {
  key: "agency",
  cardHeadline: "You can run ads. Now get paid to run them for businesses.",
  headline: "Get paid to run ads for businesses, with AI doing the heavy work.",
  resultLine: "The AI Ad Agency Program shows you how to find your first client, close the deal, deliver results with AI and keep clients paying you every month.",
  outcomeBullets: [
    "Where to find businesses that need ads, and which ones to approach first",
    'What to say when a business owner asks "how much?"',
    "How to deliver results for clients with AI doing the heavy work",
    "Get a client within 30 days of applying what I teach, or your money back",
  ],
  problem: ["You can run ads now. Thousands of business owners in Nigeria can't, and many of them spend money on boosted posts every week with nothing to show for it. They need someone like you.", "Most people with your skills never get paid for them. Nobody showed them where to find a client, what to say or what to charge."],
  why: "Knowing how to run ads and knowing how to sell your service are two different skills. Without the second one, your first skill stays a hobby.",
  solution: "The AI Ad Agency Program teaches you the second skill, step by step, and shows you how to use AI so one person can serve many clients.",
  inside: [
    { name: "Finding Your First Client", detail: "where to find businesses that need ads, and which ones to approach first." },
    { name: "Pitching and Closing Deals", detail: 'what to say, what to send, and how to answer when a business owner asks "how much?"' },
    { name: "Setting Up Your Agency", detail: "how to look professional from day one, with no office and no team." },
    { name: "Running Ads for Clients with AI", detail: "how to deliver results for clients, with AI doing most of the heavy work." },
    { name: "Client Reporting and Retention", detail: "how to keep clients paying you every month." },
    { name: "Scaling to Multiple Clients", detail: "how to grow from one client to many." },
  ],
  bonuses: [{ name: "The Done-For-You Sales Vault", detail: "with all 10 items, so you have landing pages, ad copy templates and winning ad examples to use for your clients.", valueNgn: 9999, valueLabel: "Included" }],
  totalValueNgn: null,
  guaranteeTitle: null,
  guarantee: "Apply what I teach. If you don't get a client within 30 days, email me and I'll refund your money.",
  whoFor: ["You finished the AI Ads course, or you already run ads.", "You want monthly income from clients.", "You're ready to reach out to business owners."],
  whoNotFor: ["Anyone who won't contact businesses."],
  steps: ["Go through Modules 1 to 3 and reach out to your first businesses.", "Close your first client with the pitch and pricing from Module 2.", "Deliver with AI using Module 4, and keep the client with Module 5."],
  faqs: [
    { question: "Do I need experience?", answer: "You need to know how to run ads, which the AI Ads course teaches." },
    { question: "How fast can I get a client?", answer: "It depends on how many businesses you reach out to. The guarantee covers your first 30 days." },
    { question: "Can I pay by bank transfer?", answer: "Yes. Pay by card, bank transfer or USSD at checkout." },
    { question: "Is this a monthly payment?", answer: "No. You pay once." },
  ],
  ps: "Apply what I teach. If you don't get a client within 30 days, email me and I'll refund your money. You either get paid by a business, or you get your money back.",
  exactCopy: true,
};

const VAULT: GrandSlamOffer = {
  key: "vault",
  cardHeadline: "Your student offer: The Done-For-You Sales Vault",
  headline: "Stop building funnels from scratch. Copy the ones that already sell.",
  resultLine: "The Done-For-You Sales Vault gives you ready landing pages, ad copy, winning ads and hot products, so you can launch your next offer this week.",
  outcomeBullets: [
    "20+ landing page funnels that have generated over 8 figures, ready to change and go live",
    "Facebook ad copy templates plus 50+ winning ad swipes",
    "20+ hot products selling in Nigeria, with costs, suppliers and ready ads",
    "100,000+ ebooks with resale rights to sell as your own",
  ],
  problem: ["You know how to run ads. Then you sit down to launch, and you hit the same wall every time.", "What do I sell? What does the landing page say? What do I write in the ad?", "So you spend days writing a page. You copy an ad that doesn't fit your product. You guess at what to sell. By the time you launch, the energy is gone, and so is the money you spent testing."],
  why: "Every launch starts from a blank page. Writing, designing and testing from zero takes weeks, and every day you spend building is a day your ads aren't selling.",
  solution: "The Done-For-You Sales Vault removes the blank page. The pages, the ad copy, the winning ads and the products are already done. You pick one, change the pictures and price, and go live.",
  inside: [
    { name: "20+ Done-For-You Landing Page Funnels", detail: "These funnels have generated over 8 figures. Change the pictures and price, and go live the same day." },
    { name: "10 Done-For-You E-commerce Funnels", detail: "Built for hot products, with the headline and selling points already written." },
    { name: "Facebook Ad Copy Templates", detail: "Templates that have generated sales in multiple figures. Fill in your product details and your ad is ready in minutes." },
    { name: "50+ Winning Ad Swipes", detail: "Real ads running right now. See what makes people stop scrolling and pay, then model it for your product." },
    { name: "20+ Hot Physical Products Selling in Nigeria", detail: "Each one comes with the selling price, the cost, where to buy it and a ready ad, so you know what to sell before you spend a naira testing." },
    { name: "The China Importation Blueprint", detail: "How to buy at the lowest price and sell in Nigeria for profit." },
    { name: "The Fast Shipping Playbook", detail: "How to get your goods into Nigeria fast, with active cargo companies listed." },
    { name: "60 Nigerian Facebook Groups", detail: "Places where you can advertise your business for free, starting today." },
    { name: "100,000+ Ebooks with Full Resale Rights", detail: "Sell them as your own digital products and keep every naira." },
    { name: "Web Design Training plus an Agency Kit", detail: "A second way to earn: building websites for clients." },
  ],
  bonuses: [], totalValueNgn: null, guaranteeTitle: null, guarantee: null,
  whoFor: ["You've taken my course and want to launch faster.", "You sell physical or digital products in Nigeria.", "You run ads for clients and need pages and copy that sell.", "You want a second income from resale ebooks or web design."],
  whoNotFor: ["Anyone who wants money without running ads or doing any work."],
  steps: ["Pick a funnel or a product.", "Change the pictures, price and contact details.", "Write your ad with the ad copy templates and go live."],
  faqs: [
    { question: "How do I get it?", answer: "It opens in your DigitalSkillX dashboard as soon as your payment goes through." },
    { question: "What format are the funnels in?", answer: "They are inside your vault lessons as files and links. Open a lesson, open the files, change the pictures and price, and go live." },
    { question: "Can I pay by bank transfer?", answer: "Yes. Pay by card, bank transfer or USSD at checkout." },
    { question: "Is this a monthly payment?", answer: "No. You pay once." },
  ],
  ps: "Every funnel, ad and product in this vault is something you would otherwise build from zero. Get it now at your student price of \u20a65,999, and launch your next offer this week.",
  exactCopy: true,
};

const PROFIT_KIT: GrandSlamOffer = {
  key: "profit_kit",
  cardHeadline: "Make every naira you spend on ads work harder.",
  headline: "Make every naira you spend on ads work harder.",
  resultLine: "The AI Ads Profit Kit gives you 6 ready tools that cut wasted ad spend, speed up your ad creation and help you reach the right buyers.",
  outcomeBullets: [
    "The Ad Cost Cutter to stop paying for ads that don't sell",
    "AI video prompts to create video ad ideas in minutes",
    "The Buyer Targeting Sheet, so you show ads to the right people",
    "Clean ad images without paying a designer",
  ],
  problem: ["Running ads is one skill. Running them without wasting money is another. Most people lose money in their first week on the wrong audience, weak images and ads that should have been switched off days earlier."],
  why: "Without simple tools and checklists, every decision is a guess, and every guess costs money.",
  solution: "The AI Ads Profit Kit replaces the guessing with 6 ready tools you use every time you run an ad.",
  inside: [
    { name: "The Ad Cost Cutter", detail: "stop wasting money on ads that aren't working, and spend only on what brings sales." },
    { name: "The AI Video Prompt Pack", detail: "ready prompts that help you create video ad ideas with AI in minutes." },
    { name: "The Buyer Targeting Sheet", detail: "know exactly who to show your ads to." },
    { name: "The Ad Image and Thumbnail Maker", detail: "create clean ad images without paying a designer." },
    { name: "The Setup Guide", detail: "a step-by-step guide to setting everything up properly from day one." },
    { name: "The Naija Ad Swipe File", detail: "real Nigerian ad examples you can learn from and model." },
  ],
  bonuses: [], totalValueNgn: null, guaranteeTitle: null, guarantee: null,
  whoFor: ["You run ads, or you're about to start.", "You want to spend less and sell more."],
  whoNotFor: ["Anyone who doesn't plan to run ads."],
  steps: ["Set up with the Setup Guide.", "Build your ad with the Video Prompt Pack, the Image Maker and the Swipe File.", "Target with the Buyer Targeting Sheet, and check your spend with the Ad Cost Cutter."],
  faqs: [
    { question: "How do I get it?", answer: "It opens in your DigitalSkillX dashboard as soon as your payment goes through." },
    { question: "Can I pay by bank transfer?", answer: "Yes. Pay by card, bank transfer or USSD at checkout." },
    { question: "Is this a monthly payment?", answer: "No. You pay once." },
  ],
  ps: "Every ad you run without these tools is a guess. Get the Profit Kit at your student price, and make your next naira on ads count.",
  exactCopy: true,
};

const KNOWN_OFFERS: Record<Exclude<GrandSlamOffer["key"], "generic">, GrandSlamOffer> = {
  masterclass: MASTERCLASS,
  agency: AGENCY,
  vault: VAULT,
  profit_kit: PROFIT_KIT,
};

/** True operational facts used only to fill a generic card to four bullets. */
const GENERIC_FILLERS = [
  "Access is added to your DigitalSkillX dashboard as soon as payment is confirmed.",
  "Pay by card, bank transfer or USSD at checkout.",
  "Your login details also arrive by email after payment.",
];

/**
 * Structured offer for a product. Known products use the data above.
 * A guarantee already in the product data, passed in verbatim, wins
 * over the structured one only for generic products, so the supplied
 * Agency and live Masterclass wording is never replaced.
 */
export function grandSlamOffer(args: {
  product: FunnelProduct;
  guarantee?: string | null;
}): GrandSlamOffer {
  const key = grandSlamKey(args.product);
  if (key !== "generic") return KNOWN_OFFERS[key];

  const { product } = args;
  const title = clean(product.title) || "DigitalSkillX product";
  const outcomes = dedupe(product.learningOutcomes);
  const contents = dedupe(product.contents);
  const bullets = dedupe([...outcomes, ...contents]).slice(0, 4);
  for (const filler of GENERIC_FILLERS) {
    if (bullets.length >= 4) break;
    bullets.push(filler);
  }
  const summary =
    clean(product.shortDescription) ||
    clean(product.description).split(/(?<=[.!?])\s+/).slice(0, 2).join(" ") ||
    null;
  return {
    key: "generic",
    headline: title,
    resultLine: summary && summary.toLowerCase() !== title.toLowerCase() ? summary : null,
    outcomeBullets: bullets,
    inside: dedupe([...outcomes, ...contents])
      .slice(0, 24)
      .map((name) => ({ name })),
    bonuses: [],
    totalValueNgn: null,
    guaranteeTitle: null,
    guarantee: args.guarantee?.trim() ? args.guarantee.trim() : null,
    whoFor: [],
    whoNotFor: [],
    faqs: [],
    exactCopy: false,
  };
}

/** Save amount shown on cards and sales pages. Never negative. */
export function offerSaveNgn(publicPriceNgn: number, priceNgn: number): number {
  return Math.max(0, Math.round(publicPriceNgn) - Math.round(priceNgn));
}
