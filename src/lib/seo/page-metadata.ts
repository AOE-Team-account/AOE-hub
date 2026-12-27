import type { Metadata } from "next";
import { cardParts, previewText, stripMarks } from "../text/preview";

// Browser-tab and share titles for posts, files and boards (search visibility).
// Pure helpers live here so they can be tested (scripts/tests/search-visibility.test.mjs).

export const SITE_NAME = "AOEhub";
const SHARE_IMAGE = {
  width: 1200,
  height: 630,
  alt: "AOEhub: a tree on each side of an open book with a small plant growing from it, in front of a colourful paint splash",
  type: "image/png",
};

export const DEFAULT_DESCRIPTION =
  "A free education hub for homeschool, unschool, and school families: real experience, shared philosophy, and free curriculum.";

const TITLE_WORDS = 14;
const DESCRIPTION_WORDS = 30;

function clean(text: string): string {
  return stripMarks(text).replace(/\s+/g, " ").trim();
}

/** "Title · AOEhub" (just "AOEhub" when there is no title). */
export function tabTitle(title: string | null | undefined): string {
  const t = clean(title ?? "");
  if (!t) return SITE_NAME;
  return /aoehub/i.test(t) ? t : t + " · " + SITE_NAME;
}

/** The title a card would show: the item's own title, else the body's first heading, else its first words. */
export function itemTitle(title: string | null | undefined, body: string | null | undefined): string {
  const parts = cardParts(title, body);
  if (parts.title) return clean(parts.title);
  return clean(previewText(parts.preview, TITLE_WORDS));
}

/** A short plain-text description from the body (or the site description when the body is empty). */
export function itemDescription(body: string | null | undefined, title?: string | null): string {
  const parts = cardParts(title, body);
  const d = clean(previewText(parts.preview || parts.title, DESCRIPTION_WORDS));
  return d || DEFAULT_DESCRIPTION;
}

/** Page metadata with matching share (Open Graph / X) title and description. The share picture
 *  stays the site's default (src/app/opengraph-image.png). Robots is never set here, so the
 *  layout's noindex while SITE_PRIVATE is on still applies. */
export function pageMetadata(title: string, description: string, type: "website" | "article" = "website"): Metadata {
  return {
    title,
    description,
    // Setting openGraph/twitter here replaces the layout's, and Next then leaves out the
    // site's share pictures, so name the same default picture explicitly. It is copied to
    // public/social/aoehub-share.png because Next drops a manual /opengraph-image.png.
    openGraph: { title, description, siteName: SITE_NAME, type, images: [{ ...SHARE_IMAGE, url: "/social/aoehub-share.png" }] },
    twitter: { card: "summary_large_image", title, description, images: [{ ...SHARE_IMAGE, url: "/social/aoehub-share.png" }] },
  };
}

/** Picks the text the page shows: the cached translation when there is one, else the original. */
export function shownText(original: string | null | undefined, translated: { text: string | null } | undefined): string {
  return translated?.text ? translated.text : original ?? "";
}
