/** Normalize a public asset URL for display in img/video tags. */
export function normalizeMediaUrl(url: string | null | undefined): string | null {
  if (!url?.trim()) return null;
  const trimmed = url.trim();
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  // Relative storage addresses (new cover uploads) are valid same-site URLs.
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  return null;
}
