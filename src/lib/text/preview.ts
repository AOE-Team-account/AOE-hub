// Short plain-text previews for board cards and pinned lists (Dec 17, 2026).
// The stored text uses the small marks that RichText understands; a preview
// shows the words only, with those marks removed.

/**
 * Code never shows as code in a preview: fenced blocks (` or ~~~) lose their fence lines,
 * lines indented by 4 spaces or a tab (Markdown code) lose the indent, and <pre>/<code>/<kbd>
 * tags are removed. The words inside stay, as plain text.
 */
export function stripCode(text: string): string {
  return (text ?? "")
    .replace(/<\/?(?:pre|code|kbd|samp)\b[^>]*>/gi, "")
    .replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*$/gm, "")
    .replace(/`{3,}|~{3,}/g, "")
    .replace(/^(?: {4}|\t)+/gm, "");
}

/**
 * A post with no title of its own often starts with a heading line (for example
 * "# Brief Home Training Program"). For pinned previews, use that first line as the
 * title and the rest as the body, so the title sits on its own line.
 */
export function splitLeadTitle(body: string): { title: string; body: string } {
  // Editor HTML: a heading or paragraph is its own line.
  const text = (body ?? "").replace(/\r\n?/g, "\n")
    .replace(/<\/(?:h[1-6]|p|div|li|blockquote|pre)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n");
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i >= lines.length) return { title: "", body: "" };
  const first = lines[i].trim();
  const rest = lines.slice(i + 1).join("\n").trim();
  const plainFirst = stripMarks(first);
  const words = plainFirst.split(/\s+/).filter(Boolean).length;
  const cjk = (plainFirst.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const headingLike = /^#{1,6}\s+/.test(first) || /^<h[1-6]\b/i.test(first) || /^\*\*[^*]+\*\*$/.test(first)
    || (plainFirst.length <= 80 && !/[.!?。！？:：,，;；]$/.test(plainFirst) && (words <= 14 || cjk > 0));
  if (rest && headingLike) return { title: first, body: rest };
  return { title: "", body: body ?? "" };
}

/**
 * Links written as "[LINK](https://…)" (Wen Huang's posts put one before the text) are only a
 * link label, so a preview drops them instead of showing the word "LINK" (Dec 18, 2026).
 */
export function dropLinkLabels(text: string): string {
  return (text ?? "")
    .replace(/\[LINK\]\((?:https?:\/\/[^)\s]*)\)/gi, " ")
    .replace(/<a\b[^>]*>\s*LINK\s*<\/a>/gi, " ");
}

/**
 * The post detail page (Dec 18, 2026): a "[LINK](https://…)" label at the very START of the body
 * (Wen Huang's posts) is removed, so the page does not begin with the word "LINK". Links later in
 * the body stay as they are.
 */
export function stripLeadingLinkLabel(text: string | null | undefined): string {
  return (text ?? "").replace(
    /^(\s*(?:<(?:p|div)\b[^>]*>\s*)?)(?:\[LINK\]\((?:https?:\/\/[^)\s]*)\)|<a\b[^>]*>\s*LINK\s*<\/a>)\s*/i,
    "$1",
  );
}

/**
 * The pinned area after machine translation (Dec 18, 2026). A translation is always the WHOLE saved
 * field, so the bold line and the preview (both cut from the body when the title comes from the
 * body) would each show the whole translated text. Split the translated text the same way as the
 * original, so the two lines never repeat each other. `title`/`body` are the translated whole
 * fields (null when that field is not translated).
 */
export function pinnedTranslatedParts(
  origTitle: string | null | undefined,
  origBody: string | null | undefined,
  tr: { title: string | null; body: string | null },
): { title: string; preview: string } {
  const orig = pinnedParts(origTitle, origBody);
  if (!tr.body && !tr.title) return { title: orig.title, preview: orig.preview };
  const title = orig.titleFromBody ? "" : tr.title ?? origTitle ?? "";
  const body = tr.body ?? origBody ?? "";
  const p = pinnedParts(title, body);
  return { title: p.title, preview: p.preview };
}

/** Remove the simple formatting marks, leaving plain words. */
export function stripMarks(text: string): string {
  return stripCode(dropLinkLabels(text ?? ""))
    .replace(/\r\n?/g, "\n")
    .replace(/<[^>\n]{1,200}>/g, "") // leftover HTML tags
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1") // [text](link) -> text
    .replace(/\[\/?(small|large)\]/g, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "") // headings
    .replace(/^[ \t]*>[ \t]?/gm, "") // quotes
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, "") // list marks
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/~~([^~\n]+)~~/g, "$1")
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?![\w*])/g, "$1$2")
    .replace(/[*~`]+/g, "")
    .replace(/[ \t]*\n[ \t]*/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/**
 * Plain preview of at most `maxWords` words. Chinese and Japanese have no
 * spaces, so each such character counts as half a word (about 2 characters
 * per word). Adds "…" when something was cut.
 */
export function previewText(text: string, maxWords: number): string {
  const plain = stripMarks(text);
  const budget = maxWords * 2;
  let used = 0;
  let out = "";
  let inWord = false;
  for (const ch of plain) {
    if (CJK.test(ch)) { used += 1; inWord = false; }
    else if (/\s/.test(ch)) { inWord = false; }
    else if (!inWord) { used += 2; inWord = true; }
    if (used > budget) return out.trimEnd().replace(/[\s,.;:，。；：、]+$/, "") + "…";
    out += ch;
  }
  return out;
}

/**
 * The title line and the preview text of a card (Dec 17, 2026).
 * Title: the post's own title, or if it has none, the body's first heading when the body
 * starts with one ("# Heading", "[large]Heading[/large]", "**Heading**" alone on its line,
 * or an HTML <h1>-<h6> / heading paragraph). The preview is the body without that heading,
 * so the title is not repeated. With no title and no heading, title is "" and the preview
 * is the whole body.
 */
export function cardParts(title: string | null | undefined, body: string | null | undefined): { title: string; preview: string; titleFromBody: boolean } {
  // A leading "[LINK](url)" label goes first, so a heading right after it can still be the title.
  const src = dropLinkLabels(body ?? "").replace(/\r\n?/g, "\n");
  const own = (title ?? "").trim();
  const lead = leadingHeading(src);
  if (own) {
    const same = lead && stripMarks(lead.heading).toLowerCase() === stripMarks(own).toLowerCase();
    return { title: own, preview: same ? lead!.rest : src, titleFromBody: false };
  }
  if (lead) return { title: lead.heading, preview: lead.rest, titleFromBody: true };
  return { title: "", preview: src, titleFromBody: false };
}

function leadingHeading(src: string): { heading: string; rest: string } | null {
  // HTML body: turn block ends into line breaks so the first block is the first line.
  const text = src.replace(/<\/(?:h[1-6]|p|div|li|blockquote|pre)>/gi, "\n").replace(/<br\s*\/?>/gi, "\n");
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i >= lines.length) return null;
  const first = lines[i].trim();
  let heading = "";
  let restLines = lines.slice(i + 1);
  let m: RegExpMatchArray | null;
  if ((m = first.match(/^#{1,6}\s+(.+?)\s*#*$/))) heading = m[1];
  else if ((m = first.match(/^\[large\]\s*(.+?)\s*\[\/large\]\s*(.*)$/i))) {
    heading = m[1];
    if (m[2].trim()) restLines = [m[2], ...restLines];
  } else if ((m = first.match(/^\*\*([^*]+)\*\*$/))) heading = m[1];
  else if ((m = first.match(/^<h[1-6]\b[^>]*>(.*?)<\/h[1-6]>/i))) heading = m[1];
  else if ((m = first.match(/^<(p|div)\b[^>]*(?:role=["']heading["']|class=["'][^"']*heading)[^>]*>(.*?)<\/\1>/i))) heading = m[2];
  else if (/^<(?:p|div)\b[^>]*(?:role=["']heading["']|class=["'][^"']*heading)/i.test(first)) heading = first;
  if (!heading.trim() && restLines.some((l) => l.trim())) {
    // A plain first line with no marks, short and not a sentence, followed by more text
    // (for example "Brief Home Training Program for Children (Ages 0-14)"): treat it as the heading.
    const plain = stripMarks(first);
    const words = plain.split(/\s+/).filter(Boolean).length;
    const cjk = (plain.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
    const marked = /^(?:\[LINK\]|\[|https?:|[-*+>]|\d+[.)]\s|```|~~~| {4}|\t)/i.test(first) || /^\s{4}|^\t/.test(lines[i]);
    if (!marked && plain && plain.length <= 80 && !/[.!?。！？,，;；]$/.test(plain) && (words <= 14 || cjk >= 4)) heading = first;
  }
  if (!heading.trim()) return null;
  return { heading: heading.trim(), rest: restLines.join("\n").trim() };
}

const norm = (t: string) => stripMarks(t).toLowerCase().replace(/[\s…]+/g, " ").trim();

/**
 * The preview under a pinned title line (Dec 18, 2026). A post with no title of its own and no
 * heading uses the start of its text as the bold line; the preview must then start AFTER those
 * words, not repeat them. Returns "" when nothing is left (the preview line is then hidden).
 */
export function previewAfterTitle(title: string, preview: string): string {
  const t = norm(title);
  if (!t) return preview;
  const plain = stripMarks(preview);
  const p = norm(preview);
  if (p === t || t.startsWith(p)) return "";
  if (!p.startsWith(t)) return preview;
  // Walk the plain preview until the title's characters (ignoring spaces) are used up.
  const want = t.replace(/ /g, "");
  let seen = "";
  let i = 0;
  const chars = [...plain];
  while (i < chars.length && seen.length < want.length) {
    const ch = chars[i].toLowerCase();
    if (!/\s/.test(ch)) seen += ch;
    i++;
  }
  return chars.slice(i).join("").replace(/^[\s,.;:!?，。；：、！？—–-]+/, "").trim();
}

/**
 * Title line and preview for the pinned area. Like cardParts, but when a post has no title and
 * no heading, the first sentence (or about the first 12 words) becomes the bold line and the
 * preview is only what comes after it.
 */
export function pinnedParts(title: string | null | undefined, body: string | null | undefined): { title: string; preview: string; titleFromBody: boolean } {
  const parts = cardParts(title, body);
  if (parts.title) return { ...parts, preview: previewAfterTitle(parts.title, parts.preview) };
  const plain = stripMarks(parts.preview);
  if (!plain) return parts;
  const m = /^(.{8,90}?[.!?。！？])(?:\s|$)/.exec(plain);
  let lead = m ? m[1] : "";
  if (!lead) {
    const words = plain.split(/\s+/);
    lead = plain.length > 80 || words.length > 12 ? (CJK.test(plain) && words.length <= 1 ? [...plain].slice(0, 30).join("") : words.slice(0, 12).join(" ")) : "";
  }
  if (!lead) return parts;
  return { title: lead, preview: previewAfterTitle(lead, plain), titleFromBody: true };
}
