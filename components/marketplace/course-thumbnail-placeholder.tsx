import { cn } from "@/lib/utils";

/**
 * Fallback cover mockup for listings with no cover image: the product
 * name and its real subtitle on a plain dark panel. No stock photos
 * and no invented claims of any kind. The panel colour is picked
 * deterministically from the title so a product always looks the
 * same. White text on every panel colour passes 4.5:1 contrast.
 */
const PANELS = [
  "bg-[#7A0C0C]",
  "bg-[#1F3A5F]",
  "bg-[#14532D]",
  "bg-[#3B2F63]",
  "bg-[#5C3A11]",
  "bg-[#134E4A]",
] as const;

export function coverPanelClass(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i += 1) {
    hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  }
  return PANELS[hash % PANELS.length];
}

export function CourseThumbnailPlaceholder({
  title,
  subtitle,
  className,
  size = "default",
}: {
  title: string;
  subtitle?: string | null;
  className?: string;
  size?: "default" | "compact" | "hero";
}) {
  const cleanTitle = title.trim() || "DigitalSkillX";
  const cleanSubtitle = subtitle?.trim() || null;

  return (
    <div
      className={cn(
        "relative flex h-full w-full flex-col justify-between overflow-hidden text-left text-white",
        coverPanelClass(cleanTitle),
        className,
      )}
      aria-hidden
    >
      <div
        className={cn(
          "relative flex h-full flex-col justify-between",
          size === "hero" ? "px-6 py-6 sm:px-8" : size === "compact" ? "p-2" : "px-4 py-4",
        )}
      >
        <p
          className={cn(
            "font-semibold uppercase tracking-[0.2em] text-white",
            size === "compact" ? "text-[8px]" : "text-[10px]",
          )}
        >
          DigitalSkillX
        </p>
        <div>
          <p
            className={cn(
              "font-display font-bold leading-tight text-white",
              size === "hero"
                ? "line-clamp-3 text-2xl sm:text-3xl"
                : size === "compact"
                  ? "line-clamp-2 text-[11px]"
                  : "line-clamp-3 text-base",
            )}
          >
            {cleanTitle}
          </p>
          {cleanSubtitle && size !== "compact" ? (
            <p
              className={cn(
                "mt-2 line-clamp-2 leading-snug text-white",
                size === "hero" ? "text-sm" : "text-xs",
              )}
            >
              {cleanSubtitle}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
