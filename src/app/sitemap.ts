import type { MetadataRoute } from "next";
import { isPrivateSite, siteUrl } from "@/lib/site-private";
import { POLICY_SLUGS } from "@/lib/policies/slugs";

export const dynamic = "force-dynamic";

// Only the pages anyone can open without an account. Empty when SITE_PRIVATE
// is on (the default if unset), and until SITE_URL is set. force-dynamic so
// this follows the process env at request time.
export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  if (isPrivateSite() || !base) return [];
  const pages = ["", "/experience", "/files", "/takedown", ...POLICY_SLUGS.map((s) => `/policy/${s}`)];
  return pages.map((p) => ({ url: `${base}${p}` }));
}
