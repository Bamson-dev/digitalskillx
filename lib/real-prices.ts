/**
 * Real selling prices (owner brief 2026-12-27). A product's public
 * price is what it actually sells for at checkout today, never a
 * worth/value figure from a sales page.
 *
 * Profit Kit sells for ₦4,999 for everyone, students included, with
 * no student discount. "Worth ₦19,999" is display only.
 * Agency live page aimoneycode.com.ng/ai-ad-agency/ sells at ₦29,999
 * (₦39,999 is the crossed figure on that page), so public is ₦29,999
 * and student is ₦17,999.
 * Other products keep their database price, which matches their live
 * student prices at 40% off (Build Software ₦49,999/₦29,999, AI Video
 * ₦19,999/₦11,999, Get People To Pay You ₦19,999/₦11,999, Facebook Ad
 * Mastery Affiliate ₦14,999/₦8,999). No live page was found to check
 * those four against; they are listed NEEDS YOU in the report.
 */
export type RealPrice = {
  publicPriceNgn: number;
  fixedPriceNgn?: number;
  worthNgn?: number;
};

const BY_ID: Record<string, RealPrice> = {
  "cfc7540d-abe2-4025-aed5-7b8df65942e0": { publicPriceNgn: 4999, fixedPriceNgn: 4999, worthNgn: 19999 },
  "dd37c19c-2f01-4be2-b7bb-5723b6188cc7": { publicPriceNgn: 9999 },
  "4e2a16b5-bbfb-4a00-939c-87c7eb5f2afb": { publicPriceNgn: 14999 },
  "928bbf3f-0e5e-40eb-a1a6-942e6e7b84ea": { publicPriceNgn: 29999 },
};

export function realPriceFor(p: { id: string; title: string }): RealPrice | null {
  if (BY_ID[p.id]) return BY_ID[p.id];
  const t = p.title.toLowerCase();
  if (/profit kit/.test(t)) return BY_ID["cfc7540d-abe2-4025-aed5-7b8df65942e0"];
  if (/done[-\s]?for[-\s]?you.*vault|sales vault/.test(t)) return { publicPriceNgn: 9999 };
  if (/ai ad agency|agency program/.test(t)) return { publicPriceNgn: 29999 };
  if (/ai ads automation masterclass/.test(t)) return { publicPriceNgn: 14999 };
  // Owner brief 2027-01-01: Simple Ads That Bring Buyers is ₦5,000 with no student discount.
  if (t === "simple ads that bring buyers") return { publicPriceNgn: 5000, fixedPriceNgn: 5000 };
  return null;
}

export function isProfitKit(p: { id: string; title: string }): boolean {
  return p.id === "cfc7540d-abe2-4025-aed5-7b8df65942e0" || /profit kit/i.test(p.title);
}

export type GrandSlamPriceKey = "masterclass" | "agency" | "vault" | "profit_kit";
const GRAND_SLAM_PRICES: Record<GrandSlamPriceKey, { publicPriceNgn: number; studentPriceNgn: number }> = {
  masterclass: { publicPriceNgn: 14999, studentPriceNgn: 8999 },
  agency: { publicPriceNgn: 29999, studentPriceNgn: 17999 },
  vault: { publicPriceNgn: 9999, studentPriceNgn: 5999 },
  profit_kit: { publicPriceNgn: 4999, studentPriceNgn: 4999 },
};
/** Canonical Grand Slam display prices; never a DB, worth or proof figure. */
export function grandSlamPrice(key: string, isStudent: boolean): { publicPriceNgn: number; priceNgn: number } | null {
  const p = GRAND_SLAM_PRICES[key as GrandSlamPriceKey];
  return p ? { publicPriceNgn: p.publicPriceNgn, priceNgn: isStudent ? p.studentPriceNgn : p.publicPriceNgn } : null;
}
