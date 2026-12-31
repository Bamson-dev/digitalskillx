/**
 * Part 2 + 3 (grow sales): automatic /p/[slug] sales pages for every
 * published paid product, plus listing fallbacks and the listing audit.
 * Pure rules only, no DB and no server-only imports, so slug, copy and
 * audit logic are unit-testable offline. Server wiring lives in
 * app/p/[slug]/page.tsx and the admin listings audit page.
 *
 * Copy rules: true facts from the product data only. No invented
 * results, stories, testimonials, numbers or deadlines. No pidgin, no
 * em dash, no emoji, no "not this, but that" framing in generated copy.
 * A guarantee is shown only when it already exists word for word in
 * the product data (sales page offer/section, or a guarantee sentence
 * in the description), or in the structured Grand Slam offer data in
 * lib/grand-slam-offers.ts, and it is printed verbatim.
 */
import {
  cleanCopy,
  formatNgn,
  productKey,
  type FunnelProduct,
  type PriceQuote,
} from "@/lib/funnel/core";
import {
  grandSlamKey,
  grandSlamOffer,
  type GrandSlamOffer,
  type OfferItem,
} from "@/lib/grand-slam-offers";

export { GRAND_SLAM_COPY_GAPS, grandSlamOffer } from "@/lib/grand-slam-offers";
export type { GrandSlamOffer, OfferItem } from "@/lib/grand-slam-offers";

// ── Slug ─────────────────────────────────────────────────────────────

/** Short stable suffix from the product id, so slugs never collide. */
export function productSlugSuffix(id: string): string {
  const alnum = String(id ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return alnum.slice(0, 8) || "product";
}

export function slugifyTitle(title: string): string {
  const slug = String(title ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  return slug || "product";
}

/**
 * Stable sales page slug: title slug plus the id suffix. If the title
 * is edited later the suffix still resolves to the same product, so
 * old links keep working.
 */
export function productSlug(p: Pick<FunnelProduct, "id" | "title">): string {
  return `${slugifyTitle(p.title)}-${productSlugSuffix(p.id)}`;
}

export function productPagePath(
  p: Pick<FunnelProduct, "id" | "title">,
  surface?: string,
): string {
  const base = `/p/${productSlug(p)}`;
  return surface ? `${base}?surface=${encodeURIComponent(surface)}` : base;
}

/**
 * Resolve a /p slug against the catalog: exact slug first, then the
 * id suffix (covers title edits), then a bare product id.
 */
export function findProductBySlug(
  catalog: FunnelProduct[],
  slug: string,
): FunnelProduct | null {
  const wanted = String(slug ?? "").trim().toLowerCase();
  if (!wanted) return null;
  const exact = catalog.find((p) => productSlug(p) === wanted);
  if (exact) return exact;
  // Bare title slug (no id suffix, no admin Sales Page): render the
  // Grand Slam page from catalog/template data instead of 404.
  const byTitle = catalog.filter((p) => slugifyTitle(p.title) === wanted);
  if (byTitle.length === 1) return byTitle[0];
  const aliasKey: Record<string, string> = {
    "ai-ads-automation-masterclass": "masterclass",
    "ai-ad-agency-program": "agency",
    "done-for-you-sales-vault": "vault",
    "sales-vault": "vault",
    "ai-ads-profit-kit": "profit_kit",
    "profit-kit": "profit_kit",
  };
  const key = aliasKey[wanted];
  if (key) {
    const byKey = catalog.filter((p) => grandSlamKey(p) === key);
    if (byKey.length >= 1) return byKey[0];
  }
  const suffix = wanted.split("-").pop() ?? "";
  if (suffix.length >= 6) {
    const bySuffix = catalog.filter((p) => productSlugSuffix(p.id) === suffix);
    if (bySuffix.length === 1) return bySuffix[0];
  }
  return catalog.find((p) => p.id.toLowerCase() === wanted) ?? null;
}

// ── Copy cleaning ────────────────────────────────────────────────────

const EMOJI_RE =
  /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu;

/** Clean display copy: no em/en dash, no emoji, tidy spacing. */
export function cleanDisplayCopy(text: string): string {
  return cleanCopy(String(text ?? "").replace(EMOJI_RE, " "))
    .replace(/\s+([.,!?;:])/g, "$1")
    .trim();
}

function sentences(text: string): string[] {
  return cleanDisplayCopy(text)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
}

function paragraphs(text: string): string[] {
  return String(text ?? "")
    .split(/\n{2,}|\r\n{2,}/)
    .map((p) => cleanDisplayCopy(p))
    .filter((p) => p.length > 3);
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const cleaned = cleanDisplayCopy(item);
    const key = cleaned.toLowerCase();
    if (cleaned.length <= 3 || seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

// ── Guarantee (verbatim only) ────────────────────────────────────────

/**
 * Guarantee text that already exists in the data, word for word.
 * Sources in order: published sales page offer guarantee, a guarantee
 * section body, then a guarantee sentence inside the description.
 * Returns null when no guarantee exists. Never invents one.
 */
export function extractGuarantee(args: {
  offerGuarantee?: string | null;
  sectionGuarantee?: string | null;
  description?: string | null;
}): string | null {
  for (const candidate of [args.offerGuarantee, args.sectionGuarantee]) {
    const text = String(candidate ?? "").trim();
    if (text.length > 3) return text;
  }
  const description = String(args.description ?? "");
  for (const raw of description.split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = raw.trim();
    if (/\bguarantee[ds]?\b/i.test(sentence) && sentence.length > 10) {
      return sentence;
    }
  }
  return null;
}

// ── Fallback summary (Part 3) ────────────────────────────────────────

/**
 * One line summary from real contents when short description and
 * description are missing. Returns null when there is nothing true
 * to say, so the listing shows no invented blurb.
 */
export function fallbackSummary(p: {
  shortDescription?: string | null;
  description?: string | null;
  contents?: string[];
  learningOutcomes?: string[];
  categoryName?: string | null;
}): string | null {
  const short = cleanDisplayCopy(p.shortDescription ?? "");
  if (short) return short;
  const firstSentences = sentences(p.description ?? "").slice(0, 2).join(" ");
  if (firstSentences) return firstSentences;
  const inside = dedupe([...(p.learningOutcomes ?? []), ...(p.contents ?? [])]);
  if (inside.length >= 3) {
    return `Covers ${inside[0]}, ${inside[1]} and ${inside[2]}.`;
  }
  if (inside.length === 2) return `Covers ${inside[0]} and ${inside[1]}.`;
  if (inside.length === 1) return `Covers ${inside[0]}.`;
  const category = cleanDisplayCopy(p.categoryName ?? "");
  if (category) return `${category} training on DigitalSkillX.`;
  return null;
}

// ── Sales page copy ──────────────────────────────────────────────────

export type ProductPageCopy = {
  headline: string;
  sub: string | null;
  problem: string[];
  inside: string[];
  insideItems: OfferItem[];
  bonuses: OfferItem[];
  totalValueNgn: number | null;
  outcomeBullets: string[];
  insideCountLabel: string | null;
  whoFor: string[];
  whoNotFor: string[];
  guarantee: string | null;
  guaranteeTitle: string | null;
  faqs: Array<{ question: string; answer: string }>;
  offer: GrandSlamOffer;
};

export function buildProductPageCopy(args: {
  product: FunnelProduct;
  quote: PriceQuote;
  isStudent: boolean;
  guarantee?: string | null;
}): ProductPageCopy {
  const { product, quote } = args;
  const title = cleanDisplayCopy(product.title) || "DigitalSkillX product";
  const extractedGuarantee = args.guarantee?.trim() ? args.guarantee.trim() : null;
  const offer = grandSlamOffer({ product, guarantee: extractedGuarantee });
  const knownOffer = offer.key !== "generic";
  const inside = knownOffer
    ? offer.inside.map((item) => item.name)
    : dedupe([...product.learningOutcomes, ...product.contents]).slice(0, 24);
  // Supplied or live guarantee wording wins for known products.
  const guarantee = offer.guarantee ?? extractedGuarantee;

  const sub =
    offer.resultLine ??
    fallbackSummary(product) ??
    (inside.length
      ? `Inside: ${inside.slice(0, 3).join(", ")}.`
      : null);

  // Problem section: the product description as written, cleaned of
  // dashes and emoji. When the guarantee sentence came from the
  // description it is shown once, in the guarantee block.
  let problem = offer.problem?.length ? offer.problem : paragraphs(product.description);
  if (guarantee && product.description.includes(guarantee)) {
    problem = paragraphs(product.description.replace(guarantee, " "));
  }
  if (!problem.length && product.shortDescription) {
    problem = paragraphs(product.shortDescription);
  }
  if (!problem.length && inside.length) {
    problem = [
      `This product teaches ${inside.slice(0, 3).join(", ")}. ` +
        `Every part is listed below so you can see exactly what you are paying for before you buy.`,
    ];
  }

  const lessonCount = product.lessonCount ?? 0;
  const moduleCount = product.moduleCount ?? 0;
  const insideCountLabel =
    product.type === "course" && lessonCount > 0
      ? moduleCount > 1
        ? `${moduleCount} modules, ${lessonCount} lessons`
        : `${lessonCount} lessons`
      : null;

  const whoFor: string[] = [...offer.whoFor];
  for (const outcome of dedupe(product.learningOutcomes).slice(0, 4)) {
    if (knownOffer && offer.whoFor.length) break;
    whoFor.push(`You want this result: ${outcome.replace(/[.\s]+$/, "")}.`);
  }
  if (product.categoryName) {
    whoFor.push(`You are learning ${cleanDisplayCopy(product.categoryName)}.`);
  }
  for (const tag of dedupe(product.tags).slice(0, 3)) {
    whoFor.push(`You want to learn about ${tag}.`);
  }
  if (!whoFor.length && inside.length) {
    whoFor.push(`You want to learn ${inside[0].replace(/[.\s]+$/, "")}.`);
  }

  const faqs: ProductPageCopy["faqs"] = [
    ...offer.faqs,
    {
      question: `How do I get ${title} after I pay?`,
      answer:
        "As soon as your payment is confirmed, the product is added to your DigitalSkillX dashboard and you can start immediately. Your login details also arrive by email.",
    },
    {
      question: "How can I pay?",
      answer:
        "You can pay by card, bank transfer or USSD on the checkout page. Tap the buy button and the checkout opens with the price already set.",
    },
  ];
  if (quote.priceNgn < quote.publicPriceNgn) {
    faqs.push({
      question: "Why is my price lower than the public price?",
      answer: quote.isLaunchPrice
        ? `You are a student who has bought from us before, and this product is in its launch window. The public price is ${formatNgn(quote.publicPriceNgn)}. Your launch price is ${formatNgn(quote.priceNgn)}.`
        : `You are a student who has bought from us before. The public price is ${formatNgn(quote.publicPriceNgn)}. Your student price is ${formatNgn(quote.priceNgn)}, applied automatically at checkout.`,
    });
  } else if (!args.isStudent) {
    faqs.push({
      question: "Is there a student price?",
      answer:
        "Yes. Students who have bought from us before pay 40% below the public price on other products, and new products launch at 50% off for students for the first 72 hours. Log in with your student account and the lower price shows automatically.",
    });
  }
  if (inside.length) {
    faqs.push({
      question: `What is inside ${title}?`,
      answer: insideCountLabel
        ? `It has ${insideCountLabel}. The full list is on this page under "What is inside".`
        : `The full list is on this page under "What is inside", starting with ${inside[0]}.`,
    });
  }
  if (guarantee && !offer.faqs.some((f) => /guarantee|no sales/i.test(f.question))) {
    faqs.push({
      question: "Is there a guarantee?",
      answer: guarantee,
    });
  }

  return {
    headline: offer.headline,
    sub: sub && sub.toLowerCase() !== offer.headline.toLowerCase() ? sub : null,
    problem: problem.slice(0, 6),
    inside,
    insideItems: offer.inside,
    bonuses: offer.bonuses,
    totalValueNgn: offer.totalValueNgn,
    outcomeBullets: offer.outcomeBullets,
    insideCountLabel,
    whoFor: offer.whoFor.length ? offer.whoFor : dedupe(whoFor).slice(0, 6),
    whoNotFor: offer.whoNotFor,
    guarantee,
    guaranteeTitle: offer.guaranteeTitle,
    faqs,
    offer,
  };
}

// ── Listing audit (Part 3) ───────────────────────────────────────────

export type ListingIssueCode =
  | "missing_cover"
  | "missing_description"
  | "missing_summary"
  | "empty_contents"
  | "generic_lesson_titles"
  | "missing_lesson_lengths"
  | "price_needs_you"
  | "confirm_free";

export type ListingAuditRow = {
  key: string;
  type: FunnelProduct["type"];
  id: string;
  title: string;
  slug: string;
  priceNgn: number;
  issues: ListingIssueCode[];
  /** True when only the owner can fix it, for example a missing price. */
  needsYou: boolean;
  fallbackSummary: string | null;
  coverFallback: boolean;
};

export const LISTING_ISSUE_LABELS: Record<ListingIssueCode, string> = {
  missing_cover: "No cover image. Fallback cover mockup shows instead.",
  missing_description: "No description. Summary falls back to real contents.",
  missing_summary: "No short description. Summary falls back to description or contents.",
  empty_contents: "No modules or lessons listed yet.",
  generic_lesson_titles: "Some lesson titles are generic or raw links. Clean titles show instead.",
  missing_lesson_lengths: "Some lessons have no length. Length hides until it is set.",
  price_needs_you: "Price looks missing or inconsistent. Set the price. No price was invented.",
  confirm_free: "Priced at zero, so it lists as free. Confirm that is intended.",
};

/**
 * Audit one listing from its real data. A zero price means free by
 * design in this catalog, so it is flagged for confirmation. A price
 * is NEEDS YOU only when the data is inconsistent, for example a USD
 * price with no naira price, or an active digital product at zero.
 */
export function auditListing(args: {
  product: FunnelProduct;
  priceUsd?: number | null;
  genericLessonTitles?: number;
  lessonsMissingLength?: number;
}): ListingAuditRow {
  const p = args.product;
  const issues: ListingIssueCode[] = [];
  if (!p.imageUrl) issues.push("missing_cover");
  if (!cleanDisplayCopy(p.description)) issues.push("missing_description");
  if (!cleanDisplayCopy(p.shortDescription)) issues.push("missing_summary");
  if (p.type === "course" && (p.lessonCount ?? p.contents.length) === 0) {
    issues.push("empty_contents");
  }
  if ((args.genericLessonTitles ?? 0) > 0) issues.push("generic_lesson_titles");
  if ((args.lessonsMissingLength ?? 0) > 0) issues.push("missing_lesson_lengths");

  const usd = Number(args.priceUsd ?? 0);
  let needsYou = false;
  if (p.publicPriceNgn <= 0 && usd > 0) {
    issues.push("price_needs_you");
    needsYou = true;
  } else if (p.type === "digital_product" && p.publicPriceNgn <= 0) {
    issues.push("price_needs_you");
    needsYou = true;
  } else if (p.publicPriceNgn <= 0) {
    issues.push("confirm_free");
  }

  return {
    key: productKey(p),
    type: p.type,
    id: p.id,
    title: p.title,
    slug: productSlug(p),
    priceNgn: p.publicPriceNgn,
    issues,
    needsYou,
    fallbackSummary: fallbackSummary(p),
    coverFallback: !p.imageUrl,
  };
}
