// Host and listing are switched by env vars only; no code edit between hosts.
//   Test first:  SITE_URL=https://aoe.name SITE_PRIVATE=true   (private, noindex)
//   Official later: SITE_URL=https://aoe.ai SITE_PRIVATE=false (indexable)
// If SITE_PRIVATE is unset, the site is treated as private (safe default).
// These are server env vars, read at request time — not NEXT_PUBLIC_ — so the
// same build can serve either host when the process env changes.

function env(name: string): string {
  return (process.env[name] ?? "").trim();
}

export function isPrivateSite(): boolean {
  const v = env("SITE_PRIVATE").toLowerCase();
  // Public only when explicitly false / 0 / no. Unset or any other value
  // stays private, so a forgotten flag cannot list the site in search.
  return v !== "false" && v !== "0" && v !== "no";
}

// The public address of the hub, without a trailing slash (sitemap, canonical
// metadataBase, and absolute links). Prefer SITE_URL (runtime). NEXT_PUBLIC_SITE_URL
// is only a fallback; NEXT_PUBLIC_ values are baked in at build time if used
// in client code, so do not rely on that name to switch hosts after a build.
export function siteUrl(): string {
  return (env("SITE_URL") || env("NEXT_PUBLIC_SITE_URL")).replace(/\/+$/, "");
}

// For emails: never guess another website when this site's address is missing.
export function siteUrlForEmail(context: string): string {
  const base = siteUrl();
  if (!base) {
    console.error("SITE_URL is missing or empty (" + context + "). The email will be sent without a website link.");
  }
  return base;
}

export function siteBotUserAgent(): string {
  const base = siteUrl();
  return base ? `AOEhubBot/1.0 (+${base})` : "AOEhubBot/1.0";
}
