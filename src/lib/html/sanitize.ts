// Safe HTML for what members write with the formatting editor (Dec 17, 2026, migration 55).
// SERVER ONLY in practice: it uses sanitize-html, which is too big for the browser bundle.
// Every route that saves editor HTML cleans it here, and the pages clean it AGAIN when they
// read it from the database, so the browser only ever receives HTML from this allowlist.
//
// Allowed: p, br, h2, h3, strong, em, u, s, ul, ol, li, blockquote, a, span, mark.
// style only on span, mark, p, h2, h3 and li, and only:
//   font-size  10-48px or 0.6-3em
//   color, background-color  #rgb, #rrggbb or rgb(r, g, b)
//   text-align  left, center or right
// Links: href with https: or mailto: only; rel and target are always set by us.
import sanitizeHtml from "sanitize-html";

/** Longest editor HTML we keep (characters). The plain-text limits still apply on top. */
export const HTML_MAX = 250_000;

const FONT_SIZE = [/^(?:[1-3]\d|4[0-8])(?:\.\d{1,2})?px$/, /^(?:0\.[6-9]\d?|[12](?:\.\d{1,2})?|3(?:\.0{1,2})?)em$/];
const COLOR = [/^#[0-9a-fA-F]{3}$/, /^#[0-9a-fA-F]{6}$/, /^rgb\(\s*(?:25[0-5]|2[0-4]\d|1?\d?\d)\s*,\s*(?:25[0-5]|2[0-4]\d|1?\d?\d)\s*,\s*(?:25[0-5]|2[0-4]\d|1?\d?\d)\s*\)$/];
const ALIGN = [/^(?:left|center|right)$/];
const STYLES = { "font-size": FONT_SIZE, color: COLOR, "background-color": COLOR, "text-align": ALIGN };

export const ALLOWED_TAGS = ["p", "br", "h2", "h3", "strong", "em", "u", "s", "ul", "ol", "li", "blockquote", "a", "span", "mark"];
const STYLED_TAGS = ["span", "mark", "p", "h2", "h3", "li"];

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: ALLOWED_TAGS,
  allowedAttributes: {
    a: ["href", "rel", "target"],
    ...Object.fromEntries(STYLED_TAGS.map((t) => [t, ["style"]])),
  },
  allowedStyles: Object.fromEntries(STYLED_TAGS.map((t) => [t, STYLES])),
  allowedSchemes: ["https", "mailto"],
  allowedSchemesByTag: { a: ["https", "mailto"] },
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  // Word and other editors: old tags become their modern ones.
  transformTags: {
    b: "strong",
    i: "em",
    strike: "s",
    del: "s",
    h1: "h2",
    h4: "h3",
    h5: "h3",
    h6: "h3",
    div: "p",
    a: (tagName, attribs) => {
      const href = (attribs.href ?? "").trim();
      const ok = /^https:\/\/[^\s]+$/i.test(href) || /^mailto:[^\s]+$/i.test(href);
      return ok
        ? { tagName: "a", attribs: { href, rel: "noopener noreferrer nofollow", target: "_blank" } }
        : { tagName: "span", attribs: {} as Record<string, string> }; // a link to anything else keeps its words, not the link
    },
  },
};

/** Clean editor HTML. Returns "" for anything that is not a string or is far too long. */
export function cleanHtml(input: unknown): string {
  if (typeof input !== "string" || input.length > HTML_MAX * 3) return "";
  // Control characters and direction-changing characters (which can hide or reorder text) go first.
  const out = sanitizeHtml(input.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ""), OPTIONS).trim();
  return out.length > HTML_MAX ? "" : out;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * Plain text made from CLEANED editor HTML (call cleanHtml first). Used for the plain body column,
 * so moderation, translation, search, previews and the blocked-links check keep working.
 * Lists become "- item" and "1. item" lines, and a link keeps its address: "text (https://…)".
 */
export function htmlToText(html: string): string {
  const out: string[] = [];
  const lists: { ordered: boolean; n: number }[] = [];
  const links: { href: string; start: number }[] = [];
  let justBullet = false;
  const nl = (count = 1) => {
    const cur = out.join("");
    const have = cur.length - cur.replace(/\n+$/, "").length;
    if (cur.length === 0) return;
    if (have < count) out.push("\n".repeat(count - have));
  };
  const re = /<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[4] != null) { out.push(decode(m[4])); justBullet = false; continue; }
    const close = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (tag === "br") { out.push("\n"); continue; }
    if (tag === "p" || tag === "h2" || tag === "h3" || tag === "blockquote") {
      // Inside a list item the editor wraps the text in <p>: keep it on the bullet's line.
      if (lists.length > 0) { if (!close && !justBullet) nl(1); justBullet = false; continue; }
      nl(2);
      continue;
    }
    if (tag === "ul" || tag === "ol") {
      if (close) { lists.pop(); if (lists.length === 0) nl(2); } else { nl(1); lists.push({ ordered: tag === "ol", n: 0 }); }
      continue;
    }
    if (tag === "li") {
      if (close) { nl(1); continue; }
      nl(1);
      const top = lists[lists.length - 1];
      const indent = "  ".repeat(Math.max(0, lists.length - 1));
      if (top) { top.n += 1; out.push(indent + (top.ordered ? top.n + ". " : "- ")); } else out.push("- ");
      justBullet = true;
      continue;
    }
    if (tag === "a") {
      if (!close) {
        const href = /href="([^"]*)"/i.exec(m[3])?.[1];
        links.push({ href: href ? decode(href) : "", start: out.join("").length });
      } else {
        const l = links.pop();
        if (l && l.href) {
          const text = out.join("").slice(l.start).trim();
          const bare = l.href.replace(/^mailto:/i, "");
          if (text !== l.href && text !== bare) out.push(" (" + l.href + ")");
        }
      }
    }
  }
  return out
    .join("")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type PrepareHtmlResult =
  | { ok: true; html: string; text: string }
  | { ok: false; reason: "empty" | "html-too-long" | "text-too-long"; current: number; max: number };

/** Clean editor HTML and return detailed reason when length limits fail. */
export function prepareHtmlDetailed(input: unknown, maxText: number): PrepareHtmlResult {
  if (typeof input !== "string") return { ok: false, reason: "empty", current: 0, max: maxText };
  if (input.length > HTML_MAX * 3) return { ok: false, reason: "html-too-long", current: input.length, max: HTML_MAX };
  const stripped = input.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "");
  const out = sanitizeHtml(stripped, OPTIONS).trim();
  if (out.length > HTML_MAX) return { ok: false, reason: "html-too-long", current: out.length, max: HTML_MAX };
  if (!out) return { ok: false, reason: "empty", current: 0, max: maxText };
  const text = htmlToText(out);
  if (text.length < 1) return { ok: false, reason: "empty", current: 0, max: maxText };
  if (text.length > maxText) return { ok: false, reason: "text-too-long", current: text.length, max: maxText };
  return { ok: true, html: out, text };
}

/** Clean editor HTML and make its plain text, ready to save. Null when it is unusable or empty. */
export function prepareHtml(input: unknown, maxText: number): { html: string; text: string } | null {
  const res = prepareHtmlDetailed(input, maxText);
  return res.ok ? { html: res.html, text: res.text } : null;
}
