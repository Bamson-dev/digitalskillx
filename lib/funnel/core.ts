/**
 * Part B student sales funnel: pure rules (no DB, no server-only imports)
 * so pricing, offer-map logic, email eligibility and dashboard maths are
 * unit-testable offline. Server wiring lives in lib/funnel/server.ts.
 *
 * Pricing rules (owner brief 2026-12-24):
 * - Student = at least one paid purchase. Student price is 40% off the
 *   public price, rounded to the nearest price ending in 99.
 * - A newly launched paid product is 50% off for students for the first
 *   72 hours after launch, then the normal 40% student price.
 * - Discounts never stack past 50%. The public only ever sees and pays
 *   the public price.
 * - Zero-price ("Free") courses are never sold here: excluded from the
 *   store, every offer slot, the bundle and student/launch pricing
 *   (see lib/free-course.ts). They stay published for enrolled students.
 */

import { filterSellableProducts, isSellableProduct } from "@/lib/free-course";

export type FunnelProductType = "course" | "digital_product";
export type FunnelSlot = "bump" | "upsell" | "downsell" | "lesson" | "completion";
export type FunnelSurface =
  | FunnelSlot
  | "store"
  | "bundle"
  | "email"
  | "checkout";

export const FUNNEL_SLOTS: FunnelSlot[] = [
  "bump",
  "upsell",
  "downsell",
  "lesson",
  "completion",
];

export const STUDENT_DISCOUNT_PCT = 40;
export const LAUNCH_DISCOUNT_PCT = 50;
export const LAUNCH_WINDOW_MS = 72 * 60 * 60 * 1000;
export const MAX_DISCOUNT_PCT = 50;

export type FunnelProduct = {
  type: FunnelProductType;
  id: string;
  title: string;
  description: string;
  shortDescription: string;
  imageUrl: string | null;
  publicPriceNgn: number;
  createdAt: string | null;
  categoryName: string | null;
  tags: string[];
  learningOutcomes: string[];
  contents: string[]; // module / lesson titles, true facts from the product
  launchedAt: string | null;
  // Listing facts for /p sales pages and the listings audit. Optional
  // so existing constructors and tests keep working.
  lessonCount?: number;
  moduleCount?: number;
  genericLessonTitles?: number;
  lessonsMissingLength?: number;
  priceUsd?: number;
  /** Fixed selling price for everyone, no student/launch discount. */
  fixedPriceNgn?: number;
  /** Display-only worth figure, never charged, never struck through. */
  worthNgn?: number;
};

export function productKey(p: { type: FunnelProductType; id: string }): string {
  return `${p.type}:${p.id}`;
}

/** Nearest price ending in 99 (e.g. 8999, 23999). Never below 99. */
export function roundToNearest99(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 99) return 99;
  const rounded = Math.round((amount - 99) / 100) * 100 + 99;
  return Math.max(99, rounded);
}

/**
 * Discounted price rounded to the nearest 99 ending, clamped so the
 * discount never exceeds maxPct (rounding down past the cap moves up to
 * the next 99 ending) and never exceeds the public price.
 */
export function discountedPriceNgn(
  publicPriceNgn: number,
  pct: number,
  maxPct: number = MAX_DISCOUNT_PCT,
): number {
  const pub = Math.max(0, Math.round(publicPriceNgn));
  if (pub <= 0) return 0;
  const appliedPct = Math.min(Math.max(0, pct), maxPct, MAX_DISCOUNT_PCT);
  if (appliedPct <= 0) return pub;
  // The percentage is capped at 50 before rounding, so discounts never
  // stack past 50%. The nearest-99 rounding then applies as specified.
  let price = roundToNearest99(pub * (1 - appliedPct / 100));
  if (price >= pub) price = Math.max(99, roundToNearest99(pub - 1));
  return Math.min(price, pub);
}

export function isLaunchLive(
  launchedAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!launchedAt) return false;
  const start = new Date(launchedAt).getTime();
  if (!Number.isFinite(start)) return false;
  const t = now.getTime();
  return t >= start && t < start + LAUNCH_WINDOW_MS;
}

export function launchEndsAt(launchedAt: string): Date {
  return new Date(new Date(launchedAt).getTime() + LAUNCH_WINDOW_MS);
}

export type PriceQuote = {
  publicPriceNgn: number;
  priceNgn: number;
  discountPct: number;
  isStudentPrice: boolean;
  isLaunchPrice: boolean;
  launchEndsAt: string | null;
};

/** The one place a funnel price is decided. Public buyers pay public. */
export function quotePrice(
  product: Pick<FunnelProduct, "publicPriceNgn" | "launchedAt" | "fixedPriceNgn">,
  opts: { isStudent: boolean; now?: Date },
): PriceQuote {
  const now = opts.now ?? new Date();
  const pub = Math.max(0, Math.round(product.publicPriceNgn));
  if (product.fixedPriceNgn && product.fixedPriceNgn > 0) {
    const fixed = Math.round(product.fixedPriceNgn);
    return { publicPriceNgn: fixed, priceNgn: fixed, discountPct: 0, isStudentPrice: false, isLaunchPrice: false, launchEndsAt: null };
  }
  if (!opts.isStudent || pub <= 0) {
    return {
      publicPriceNgn: pub,
      priceNgn: pub,
      discountPct: 0,
      isStudentPrice: false,
      isLaunchPrice: false,
      launchEndsAt: null,
    };
  }
  const launch = isLaunchLive(product.launchedAt, now);
  const pct = launch ? LAUNCH_DISCOUNT_PCT : STUDENT_DISCOUNT_PCT;
  return {
    publicPriceNgn: pub,
    priceNgn: discountedPriceNgn(pub, pct),
    discountPct: pct,
    isStudentPrice: true,
    isLaunchPrice: launch,
    launchEndsAt: launch && product.launchedAt ? launchEndsAt(product.launchedAt).toISOString() : null,
  };
}

/** Complete-collection bundle: 50% of the total public price of unowned. */
export function bundlePriceNgn(unownedPublicTotalNgn: number): number {
  return discountedPriceNgn(unownedPublicTotalNgn, LAUNCH_DISCOUNT_PCT);
}

/** Bundle: 50% of discountable public total plus fixed-price items at full fixed price. */
export function bundlePriceForProducts(products: Array<Pick<FunnelProduct,"publicPriceNgn"|"fixedPriceNgn">>): number {
  // Zero-price ("Free") products are never part of the bundle.
  const sellable = filterSellableProducts(products);
  const fixed = sellable.filter(p=>p.fixedPriceNgn).reduce((s,p)=>s+Math.round(p.fixedPriceNgn!),0);
  const rest = sellable.filter(p=>!p.fixedPriceNgn).reduce((s,p)=>s+p.publicPriceNgn,0);
  return fixed + (rest>0 ? bundlePriceNgn(rest) : 0);
}

// ── Product classification + automatic offer map ─────────────────────

export type ProductKind =
  | "agency"
  | "ads"
  | "done_for_you"
  | "tools"
  | "advanced"
  | "beginner"
  | "general";

const KIND_PATTERNS: Array<[ProductKind, RegExp]> = [
  ["agency", /\bagency\b/i],
  ["done_for_you", /done[-\s]?for[-\s]?you|sales vault|\bvault\b/i],
  ["beginner", /beginner|foundation|basics|getting started|start here|introduction|fundamental/i],
  ["ads", /\bads?\b|advertis|meta ads|facebook ads|instagram ads|media buy/i],
  ["tools", /\btools?\b|template|swipe|prompt|profit kit|\bkit\b|checklist|scripts?\b/i],
  ["advanced", /advanced|masterclass|mastery|\bpro\b|scale|scaling|expert/i],
];

export function classifyProduct(
  p: Pick<FunnelProduct, "title" | "shortDescription" | "categoryName" | "tags">,
): ProductKind {
  const hay = [p.title, p.shortDescription, p.categoryName ?? "", ...p.tags].join(" ");
  for (const [kind, re] of KIND_PATTERNS) {
    if (re.test(hay)) return kind;
  }
  return "general";
}

/** Topic tag for lesson offers, from the lesson title. */
export function lessonTopicTag(lessonTitle: string): string {
  const t = lessonTitle.toLowerCase();
  if (/agency|client|certificate|final|congratulations|next step/.test(t)) return "agency";
  if (/ad cost|cost per|targeting|audience|budget|spend|optimis|optimiz|pixel/.test(t)) return "tools";
  if (/landing|funnel|checkout|sales page|what to sell|product to sell|offer/.test(t)) return "done_for_you";
  if (/ad\b|ads\b|advertis|campaign|meta|facebook|instagram/.test(t)) return "ads";
  if (/email|whatsapp|follow/.test(t)) return "email";
  if (/video|creative|content|reel/.test(t)) return "content";
  if (/tool|template|prompt|automation|ai\b/.test(t)) return "tools";
  if (/sales|sell|closing|price|pricing/.test(t)) return "sales";
  return "general";
}

function topicWords(p: FunnelProduct): Set<string> {
  const stop = new Set(["the", "and", "for", "with", "your", "you", "how", "course", "program", "training"]);
  return new Set(
    [p.title, p.categoryName ?? "", ...p.tags]
      .join(" ")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !stop.has(w)),
  );
}

/**
 * Rank candidate offers for a source product, best first.
 * Owner logic: beginner leads to advanced or tools, tools lead to
 * done-for-you, finished ads leads to the AI Ad Agency. Same-topic
 * products rank above unrelated ones. The source itself is excluded.
 */
export function rankCandidates(
  source: FunnelProduct,
  catalog: FunnelProduct[],
  slot: FunnelSlot,
): FunnelProduct[] {
  const sourceKind = classifyProduct(source);
  const sourceWords = topicWords(source);
  const preferred: ProductKind[] =
    slot === "completion" && sourceKind === "ads"
      ? ["agency", "done_for_you", "advanced", "tools"]
      : sourceKind === "ads"
        ? ["agency", "tools", "done_for_you", "advanced"]
        : sourceKind === "beginner"
          ? ["advanced", "tools", "done_for_you", "ads"]
          : sourceKind === "tools" || sourceKind === "done_for_you"
            ? ["done_for_you", "agency", "advanced", "tools"]
            : sourceKind === "agency"
              ? ["done_for_you", "tools", "advanced", "ads"]
              : sourceKind === "advanced"
                ? ["agency", "done_for_you", "tools", "advanced"]
                : ["advanced", "tools", "done_for_you", "ads", "agency"];

  const score = (c: FunnelProduct): number => {
    const kind = classifyProduct(c);
    const kindRank = preferred.indexOf(kind);
    let s = kindRank === -1 ? 0 : (preferred.length - kindRank) * 10;
    const words = topicWords(c);
    for (const w of words) if (sourceWords.has(w)) s += 3;
    if (/ai ad agency/i.test(c.title) && (sourceKind === "ads" || slot === "completion")) s += 25;
    return s;
  };

  return catalog
    .filter((c) => productKey(c) !== productKey(source) && isSellableProduct(c))
    .map((c) => ({ c, s: score(c) }))
    .sort((a, b) => {
      if (b.s !== a.s) return b.s - a.s;
      // Bump and downsell favour the smaller add-on; upsell and
      // completion favour the bigger next step.
      if (slot === "bump" || slot === "downsell") {
        return a.c.publicPriceNgn - b.c.publicPriceNgn;
      }
      return b.c.publicPriceNgn - a.c.publicPriceNgn;
    })
    .map((x) => x.c);
}

export type OfferMapEntry = {
  sourceType: FunnelProductType;
  sourceId: string;
  slot: FunnelSlot;
  topicTag: string;
  targetType: FunnelProductType;
  targetId: string;
  isAuto: boolean;
  isActive: boolean;
};

/**
 * Automatic map for one source product: a different best target per slot
 * where the catalog allows it, so bump, upsell and downsell are not the
 * same product three times. Lesson and completion reuse the strongest
 * next step (completion for ads is the Agency).
 */
export function autoMapForProduct(
  source: FunnelProduct,
  catalog: FunnelProduct[],
): OfferMapEntry[] {
  const entries: OfferMapEntry[] = [];
  const used = new Set<string>();
  const pick = (slot: FunnelSlot, allowReuse: boolean): FunnelProduct | null => {
    const ranked = rankCandidates(source, catalog, slot);
    const fresh = ranked.find((c) => !used.has(productKey(c)));
    const chosen = fresh ?? (allowReuse ? ranked[0] ?? null : null);
    if (chosen) used.add(productKey(chosen));
    return chosen ?? null;
  };
  const add = (slot: FunnelSlot, target: FunnelProduct | null, topicTag = "") => {
    if (!target) return;
    entries.push({
      sourceType: source.type,
      sourceId: source.id,
      slot,
      topicTag,
      targetType: target.type,
      targetId: target.id,
      isAuto: true,
      isActive: true,
    });
  };
  // Upsell gets first pick of the strongest next step; bump and
  // downsell take the next best different products.
  add("upsell", pick("upsell", false));
  add("bump", pick("bump", false));
  add("downsell", pick("downsell", false));
  // Lesson offers are tagged by topic; the default row covers lessons
  // whose topic has no specific row. Topic rows point at the best
  // product whose own topic matches.
  const lessonDefault = rankCandidates(source, catalog, "lesson")[0] ?? null;
  add("lesson", lessonDefault);
  for (const topic of ["ads", "agency", "funnels", "email", "content", "tools", "sales"]) {
    const match = catalog.find(
      (c) =>
        productKey(c) !== productKey(source) &&
        isSellableProduct(c) &&
        lessonTopicTag(`${c.title} ${c.categoryName ?? ""}`) === topic,
    );
    if (match && lessonDefault && productKey(match) !== productKey(lessonDefault)) {
      add("lesson", match, topic);
    }
  }
  add("completion", rankCandidates(source, catalog, "completion")[0] ?? null);
  return entries;
}

/** First ranked candidate the student does not already own. */
export function nextBestUnowned(
  ranked: FunnelProduct[],
  ownedKeys: Set<string>,
  excludeKeys: Set<string> = new Set(),
): FunnelProduct | null {
  return (
    ranked.find(
      (c) => !ownedKeys.has(productKey(c)) && !excludeKeys.has(productKey(c)),
    ) ?? null
  );
}

/**
 * Resolve what to actually show: the mapped target if unowned, otherwise
 * the next best unowned product. Never offers something already owned.
 */
export function resolveOfferTarget(args: {
  source: FunnelProduct;
  slot: FunnelSlot;
  catalog: FunnelProduct[];
  ownedKeys: Set<string>;
  mappedTargetKey?: string | null;
  excludeKeys?: Set<string>;
}): FunnelProduct | null {
  const { source, slot, catalog, ownedKeys } = args;
  const exclude = args.excludeKeys ?? new Set<string>();
  if (args.mappedTargetKey) {
    const mapped = catalog.find((c) => productKey(c) === args.mappedTargetKey);
    if (
      mapped &&
      isSellableProduct(mapped) &&
      !ownedKeys.has(args.mappedTargetKey) &&
      !exclude.has(args.mappedTargetKey)
    ) {
      return mapped;
    }
  }
  return nextBestUnowned(rankCandidates(source, catalog, slot), ownedKeys, exclude);
}

// ── Store ordering ───────────────────────────────────────────────────

/**
 * Store order: launch products first (ending soonest first), then best
 * matches for what the student owns, then the rest newest first.
 * Owned products stay visible with an Owned state.
 */
export function orderStoreProducts(args: {
  catalog: FunnelProduct[];
  ownedKeys: Set<string>;
  bestMatchKeys: Set<string>;
  now?: Date;
}): FunnelProduct[] {
  const now = args.now ?? new Date();
  const group = (p: FunnelProduct): number => {
    if (isLaunchLive(p.launchedAt, now) && !args.ownedKeys.has(productKey(p))) return 0;
    if (args.bestMatchKeys.has(productKey(p)) && !args.ownedKeys.has(productKey(p))) return 1;
    return 2;
  };
  // Zero-price ("Free") courses never appear in the student store,
  // even if one reaches this catalog; enrolled access is unaffected.
  return filterSellableProducts(args.catalog).sort((a, b) => {
    const ga = group(a);
    const gb = group(b);
    if (ga !== gb) return ga - gb;
    if (ga === 0) {
      return (
        launchEndsAt(a.launchedAt!).getTime() - launchEndsAt(b.launchedAt!).getTime()
      );
    }
    const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return tb - ta;
  });
}

// ── Email rules ──────────────────────────────────────────────────────

export const EMAIL_MIN_GAP_MS = 2 * 24 * 60 * 60 * 1000;

/** Max one funnel sales email per student per 2 days. */
export function emailGapOk(lastSentAt: string | null, now: Date): boolean {
  if (!lastSentAt) return true;
  return now.getTime() - new Date(lastSentAt).getTime() >= EMAIL_MIN_GAP_MS;
}

export function cleanCopy(text: string): string {
  return text
    .replace(/[—–]/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/\s+,/g, ",")
    .trim();
}

export function formatNgn(amount: number): string {
  return `₦${Math.round(amount).toLocaleString("en-NG")}`;
}

/**
 * Long, detailed sales email copy built only from true product facts:
 * title, description, learning outcomes and contents list. No invented
 * stories, results, testimonials or numbers. A deadline appears only
 * when a real launch window is running.
 */
export function buildFunnelEmailCopy(args: {
  firstName: string;
  product: FunnelProduct;
  quote: PriceQuote;
  context: "post_purchase" | "completion" | "comeback" | "launch" | "launch_reminder";
  sourceTitle?: string | null;
  now?: Date;
}): { subject: string; paragraphs: string[] } {
  const { product, quote } = args;
  const now = args.now ?? new Date();
  const title = cleanCopy(product.title);
  const inside = [
    ...product.learningOutcomes.map(cleanCopy),
    ...product.contents.map(cleanCopy),
  ]
    .filter((s) => s.length > 3)
    .slice(0, 10);
  const description = cleanCopy(product.description || product.shortDescription);

  const subject =
    args.context === "launch"
      ? `New for students: ${title}`
      : args.context === "launch_reminder"
        ? `Your student launch price for ${title} ends soon`
        : args.context === "completion"
          ? `You finished. Here is your next step: ${title}`
          : args.context === "comeback"
            ? `Your courses are waiting, and so is ${title}`
            : `Add ${title} at your student price`;

  const paragraphs: string[] = [];
  if (args.context === "completion" && args.sourceTitle) {
    paragraphs.push(
      `You have completed ${cleanCopy(args.sourceTitle)}. That is real progress, and the natural next step is ${title}.`,
    );
  } else if (args.context === "comeback") {
    paragraphs.push(
      `It has been a while since you last logged in. Your courses are still in your dashboard, ready when you are. While you are away, I want you to see ${title}, because it fits what you have already started.`,
    );
  } else if (args.context === "launch" || args.context === "launch_reminder") {
    paragraphs.push(
      `${title} is new in the student store. Because you are already a student, you get the launch price first, before it moves to the normal student price.`,
    );
  } else if (args.sourceTitle) {
    paragraphs.push(
      `You recently got ${cleanCopy(args.sourceTitle)}. The product that sits best beside it is ${title}, and as a student you do not pay the public price for it.`,
    );
  } else {
    paragraphs.push(
      `As a student, you do not pay the public price. ${title} is available to you at your student price, and here is exactly what it is.`,
    );
  }

  if (description) {
    paragraphs.push(description.slice(0, 1200));
  }

  if (inside.length >= 2) {
    paragraphs.push(`Here is what is inside ${title}:`);
    inside.forEach((item, i) => paragraphs.push(`${i + 1}. ${item}`));
  } else if (inside.length === 1) {
    paragraphs.push(`Inside ${title} you get ${inside[0]}.`);
  }

  paragraphs.push(
    quote.publicPriceNgn === quote.priceNgn
      ? `${title} is ${formatNgn(quote.priceNgn)} for everyone. One payment. Yours forever.`
      : `The public price of ${title} is ${formatNgn(quote.publicPriceNgn)}. Your student price is ${formatNgn(quote.priceNgn)}. That student price is only for people who have already bought from us, and it is applied automatically when you check out with your student account.`,
  );

  if (quote.isLaunchPrice && quote.launchEndsAt) {
    const ends = new Date(quote.launchEndsAt);
    const endsText = ends.toLocaleString("en-NG", {
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "numeric",
      minute: "2-digit",
      timeZone: "Africa/Lagos",
    });
    const hoursLeft = Math.max(1, Math.round((ends.getTime() - now.getTime()) / 3600000));
    paragraphs.push(
      `This is the launch price, and it is real. It ends on ${endsText} Lagos time, about ${hoursLeft} hours from now. After that, ${title} moves to the normal student price of ${formatNgn(discountedPriceNgn(quote.publicPriceNgn, STUDENT_DISCOUNT_PCT))}. It will still be below the public price, and the launch price will be gone.`,
    );
  }

  paragraphs.push(
    `When you tap the button below, you go to a checkout page that already has your details filled in. You can pay by card, bank transfer or USSD. As soon as your payment is confirmed, ${title} is added to your dashboard and you can start immediately.`,
  );
  paragraphs.push("[checkout link]");
  paragraphs.push(
    `If ${title} is not right for you today, ignore this email. Your current courses stay exactly as they are, and your student price stays on your account.`,
  );
  void args.firstName;
  return { subject, paragraphs };
}

// ── One-click decision ───────────────────────────────────────────────

/**
 * One-click charging is allowed only when the admin setting is ON and a
 * reusable saved authorization exists. Default OFF. A tap is always
 * required by the caller; this never authorises a charge by itself.
 */
export function oneClickAllowed(args: {
  settingEnabled: boolean;
  hasReusableAuthorization: boolean;
}): boolean {
  return args.settingEnabled && args.hasReusableAuthorization;
}

export function isPaystackTestKey(secretKey: string | null | undefined): boolean {
  return Boolean(secretKey && secretKey.trim().startsWith("sk_test_"));
}

// ── Dashboard aggregation ────────────────────────────────────────────

export type FunnelEventRow = {
  event_type: string;
  surface: string;
  target_title: string | null;
  amount_ngn: number;
  student_id: string | null;
  created_at: string;
};

export const REVENUE_SURFACES: FunnelSurface[] = [
  "bump",
  "upsell",
  "downsell",
  "lesson",
  "completion",
  "store",
  "bundle",
  "email",
];

export type SurfaceStats = {
  surface: string;
  shown: number;
  purchases: number;
  revenueNgn: number;
  conversionPct: number | null;
};

export function aggregateFunnel(events: FunnelEventRow[]): {
  bySurface: SurfaceStats[];
  totalRevenueNgn: number;
  totalPurchases: number;
  buyingStudents: number;
  avgRevenuePerStudentNgn: number;
  topProducts: Array<{ title: string; purchases: number; revenueNgn: number }>;
} {
  const bySurface = REVENUE_SURFACES.map((surface) => {
    const rows = events.filter((e) => e.surface === surface);
    const shown = rows.filter((e) => e.event_type === "shown").length;
    const bought = rows.filter((e) => e.event_type === "purchased");
    const revenueNgn = bought.reduce((s, e) => s + (Number(e.amount_ngn) || 0), 0);
    return {
      surface,
      shown,
      purchases: bought.length,
      revenueNgn,
      conversionPct: shown > 0 ? Math.round((bought.length / shown) * 1000) / 10 : null,
    };
  });
  const purchases = events.filter((e) => e.event_type === "purchased");
  const totalRevenueNgn = purchases.reduce((s, e) => s + (Number(e.amount_ngn) || 0), 0);
  const buyers = new Set(purchases.map((e) => e.student_id).filter(Boolean));
  const productMap = new Map<string, { title: string; purchases: number; revenueNgn: number }>();
  for (const e of purchases) {
    const title = e.target_title || "Unknown product";
    const row = productMap.get(title) ?? { title, purchases: 0, revenueNgn: 0 };
    row.purchases += 1;
    row.revenueNgn += Number(e.amount_ngn) || 0;
    productMap.set(title, row);
  }
  return {
    bySurface,
    totalRevenueNgn,
    totalPurchases: purchases.length,
    buyingStudents: buyers.size,
    avgRevenuePerStudentNgn:
      buyers.size > 0 ? Math.round(totalRevenueNgn / buyers.size) : 0,
    topProducts: [...productMap.values()]
      .sort((a, b) => b.revenueNgn - a.revenueNgn)
      .slice(0, 5),
  };
}
