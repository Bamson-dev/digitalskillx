/**
 * Exact cover image alt text (owner brief 2027-01-01).
 *
 * There is no per-course alt-text field in admin, so a course whose
 * cover needs specific alt wording is matched by exact title here,
 * the same pattern lib/real-prices.ts uses. Every other course keeps
 * its current alt (the course title, or the caller's fallback).
 */
const ALT_BY_NORMALIZED_TITLE: Record<string, string> = {
  "simple ads that bring buyers":
    "Simple Ads That Bring Buyers course with 6 free bonuses",
};

export function courseCoverAlt(
  title: string | null | undefined,
  fallback?: string | null,
): string {
  const normalized = String(title ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  const exact = ALT_BY_NORMALIZED_TITLE[normalized];
  if (exact) return exact;
  return String(fallback ?? "").trim() || String(title ?? "").trim();
}
