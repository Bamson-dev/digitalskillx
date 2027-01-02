"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { CourseThumbnailPlaceholder } from "@/components/marketplace/course-thumbnail-placeholder";
import { courseCoverAlt } from "@/lib/course-cover-alt";
import { cn } from "@/lib/utils";

export type CourseMediaAspect = "video" | "hero" | "portrait" | "square" | "none";

/**
 * Course thumbnails are authored at 1280×720 (16:9). Keep catalog + featured
 * frames on that ratio so object-cover fills edge-to-edge without letterboxing
 * or cropping baked-in headline text.
 */
/** Hosts allowed by next.config images.remotePatterns. Next Image throws
 * during render for any other remote host, crashing the whole page, so
 * unlisted/invalid sources fall back to the placeholder instead. */
const ALLOWED_IMAGE_HOSTS = new Set([
  "i.ytimg.com",
  "img.youtube.com",
  "supabase.digitalskillx.com",
  "www.digitalskillx.com",
  "digitalskillx.com",
]);

export function safeCourseImageSrc(src: string | null | undefined): string | null {
  const value = String(src ?? "").trim();
  if (!value) return null;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    if (ALLOWED_IMAGE_HOSTS.has(url.hostname) || url.hostname.endsWith(".supabase.co")) return value;
    return null;
  } catch {
    return null;
  }
}

/**
 * Covers uploaded in admin are served by this app itself under
 * /api/storage/<bucket>/... (lib/db/storage.ts getPublicUrl). The Next
 * image optimizer returns 400 for those URLs in production, so the
 * <Image> errored and every uploaded cover fell back to the plain
 * placeholder panel, while surfaces that bypass the optimizer (admin
 * preview, course hero <img>) showed the real cover. Serve storage
 * covers directly, exactly like those surfaces already do.
 */
export function shouldBypassCourseImageOptimizer(src: string | null | undefined): boolean {
  const value = String(src ?? "").trim();
  if (!value) return false;
  if (value.startsWith("/api/storage/")) return true;
  try {
    return new URL(value).pathname.startsWith("/api/storage/");
  } catch {
    return false;
  }
}

const ASPECT: Record<Exclude<CourseMediaAspect, "none">, string> = {
  video: "aspect-video",
  hero: "aspect-video w-full",
  portrait: "aspect-video",
  square: "aspect-square",
};

/**
 * Consistent course thumbnail / cover rendering.
 * Fixed aspect box + absolute fill + object-cover so source dimensions never drive layout.
 */
export function CourseMediaImage({
  src,
  alt,
  title,
  subtitle,
  aspect = "video",
  sizes = "(max-width: 640px) 100vw, 33vw",
  priority = false,
  className,
  frameClassName,
  placeholderSize = "default",
  unoptimized,
}: {
  src: string | null | undefined;
  alt: string;
  title?: string;
  /** Real subtitle for the fallback cover mockup when there is no image. */
  subtitle?: string | null;
  aspect?: CourseMediaAspect;
  sizes?: string;
  priority?: boolean;
  className?: string;
  /** Extra classes on the outer frame (radius, border). */
  frameClassName?: string;
  placeholderSize?: "default" | "compact" | "hero";
  unoptimized?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const safeSrc = safeCourseImageSrc(src);
  useEffect(() => {
    setFailed(false);
  }, [safeSrc]);
  const showImage = Boolean(safeSrc) && !failed;
  const bypassOptimizer = unoptimized ?? shouldBypassCourseImageOptimizer(safeSrc);
  // Fixed 16:9 frames match the authored cover ratio, so object-cover
  // shows the full image. Free-form frames (student course page hero,
  // compact rows) can be taller than 16:9; object-contain there keeps
  // the whole cover visible instead of cropping its edges/text.
  const fitClass = aspect === "none" ? "object-contain" : "object-cover";
  const label = String(title ?? "").trim() || String(alt ?? "").trim() || "Course";
  // Exact owner-supplied cover alt for named courses; all other
  // courses keep the alt their caller passed (the course title).
  const imageAlt = courseCoverAlt(title ?? alt, alt || label);

  return (
    <div
      className={cn(
        "relative w-full min-w-0 overflow-hidden bg-neutral-950",
        aspect !== "none" ? ASPECT[aspect] : "h-full w-full",
        frameClassName,
        className,
      )}
    >
      {showImage ? (
        <Image
          src={safeSrc!}
          alt={imageAlt}
          fill
          priority={priority}
          sizes={sizes}
          unoptimized={bypassOptimizer}
          className={cn("absolute inset-0 h-full w-full object-center", fitClass)}
          style={{ objectFit: aspect === "none" ? "contain" : "cover", objectPosition: "center" }}
          onError={() => setFailed(true)}
        />
      ) : (
        <CourseThumbnailPlaceholder title={label} subtitle={subtitle} size={placeholderSize} />
      )}
    </div>
  );
}
