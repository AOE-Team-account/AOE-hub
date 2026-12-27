import type { MetadataRoute } from "next";

// Sitemap building for src/app/sitemap.ts. Kept free of Next/Supabase imports so
// it can be tested on its own (scripts/tests/search-visibility.test.mjs).

export interface SitemapRow {
  id: string;
  created_at: string | null;
  updated_at?: string | null;
}

/** Reads one page of rows (from..to inclusive), like Supabase's .range(). */
export type PageReader = (from: number, to: number) => Promise<{ data: SitemapRow[] | null; error: unknown }>;

export const PAGE_SIZE = 1000;
const MAX_PAGES = 50; // safety stop: 50,000 items per board

/** Reads every row, page by page, so boards bigger than Supabase's default row limit are fully listed. */
export async function readAllPages(read: PageReader, pageSize = PAGE_SIZE): Promise<SitemapRow[]> {
  const out: SitemapRow[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * pageSize;
    const { data, error } = await read(from, from + pageSize - 1);
    if (error) throw error;
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

function lastModified(...dates: (string | null | undefined)[]): Date | undefined {
  for (const d of dates) {
    if (!d) continue;
    const t = new Date(d);
    if (!Number.isNaN(t.getTime())) return t;
  }
  return undefined;
}

export interface PublicContent {
  experience: SitemapRow[];
  files: SitemapRow[];
  buzzora: SitemapRow[];
}

export function staticPages(base: string): MetadataRoute.Sitemap {
  return ["", "/experience", "/files", "/buzzora", "/support", "/takedown"].map((p) => ({ url: base + p }));
}

export function contentEntries(base: string, content: PublicContent, policySlugs: readonly string[]): MetadataRoute.Sitemap {
  const entry = (path: string, row: SitemapRow, preferUpdated: boolean) => {
    const lm = preferUpdated ? lastModified(row.updated_at, row.created_at) : lastModified(row.created_at);
    return { url: base + path, ...(lm ? { lastModified: lm } : {}) };
  };
  return [
    ...staticPages(base),
    ...policySlugs.map((s) => ({ url: base + "/policy/" + s })),
    ...content.experience.map((r) => entry("/experience/" + r.id, r, false)),
    ...content.files.map((r) => entry("/files/" + r.id, r, true)),
    ...content.buzzora.map((r) => entry("/buzzora/" + r.id, r, false)),
  ];
}

/**
 * The sitemap: empty while the site is private or has no SITE_URL; otherwise the
 * static pages plus every public post. If loading the posts fails, the static
 * pages (and policy pages) are still returned instead of an error.
 */
export async function buildSitemap(opts: {
  privateSite: boolean;
  base: string;
  policySlugs: readonly string[];
  loadPublicContent: () => Promise<PublicContent>;
}): Promise<MetadataRoute.Sitemap> {
  if (opts.privateSite || !opts.base) return [];
  try {
    const content = await opts.loadPublicContent();
    return contentEntries(opts.base, content, opts.policySlugs);
  } catch {
    return [...staticPages(opts.base), ...opts.policySlugs.map((s) => ({ url: opts.base + "/policy/" + s }))];
  }
}
