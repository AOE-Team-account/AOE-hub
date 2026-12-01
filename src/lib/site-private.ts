// The public official site is aoe.name (aoe.ai may also be used).
// SITE_PRIVATE=true keeps a private/unlisted deployment out of search engines
// (noindex tag, X-Robots-Tag header, robots.txt that refuses everything).
// Leave it unset (or false) on the public official site, which also turns on
// the normal robots.txt and sitemap.
export function isPrivateSite(): boolean {
  const v = (process.env.SITE_PRIVATE ?? "").trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes";
}

// The public address of the hub, without a trailing slash (used by the sitemap).
export function siteUrl(): string {
  return (process.env.SITE_URL ?? process.env.NEXT_PUBLIC_SITE_URL ?? "").trim().replace(/\/+$/, "");
}
