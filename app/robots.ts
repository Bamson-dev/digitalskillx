import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/org";

export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: [
      {
        userAgent: "*",
        allow: [
          "/",
          "/learn",
          "/learn/",
          "/guides",
          "/guides/",
          "/course/",
          "/about",
          "/privacy",
          "/terms",
          "/refund-policy",
          "/support",
          "/sitemap.xml",
        ],
        disallow: ["/admin/", "/dashboard", "/courses/", "/lessons/", "/api/", "/login", "/register", "/enroll/", "/get-access"],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
  };
}
