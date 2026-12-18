// Reads the news items that Muse (Pipi) posts in Slack for the daily Buzzora job (Dec 17, 2026).
// Pure functions only (no network, no database), so they can be tested directly.
//
// One item per message (or several separated by a line of ---):
//   TITLE: ... | COUNTRY: ... | TYPE: News/Law/Regulation | DATE: YYYY-MM-DD | LINK: https://... | SUMMARY: ...
// Fields may also be on separate lines. Labels may be in any case with extra spaces. Slack wraps links as
// <https://url|text> or <https://url>. Bullets and bold marks are ignored.

export type PipiKind = "news" | "law" | "regulation";
export interface PipiItem {
  title: string;
  country: string;
  kind: PipiKind;
  date: string; // YYYY-MM-DD or ""
  link: string; // https, or "" when missing or not https
  summary: string;
}
export interface PipiParse {
  items: PipiItem[];
  /** Pieces that looked like an item (had a TITLE) but had no usable https link or no summary. */
  noLink: number;
  /** Items left out because they are the same link or the same title as an earlier item in the same messages. */
  duplicateInRun: number;
}

export const SUMMARY_MAX = 1200;
const BT = String.fromCharCode(96);
const MARKS = new RegExp("[*_" + BT + "~]", "g");

/** Removes Slack's link and mention marks: <https://a|text> -> https://a, <https://a> -> https://a. */
export function unwrapSlack(text: string): string {
  return text
    .replace(/<((?:https?|mailto):[^|>\s]+)(?:\|[^>]*)?>/gi, "$1")
    .replace(/<[@#!][^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/** Turns Slack quote lines ("&gt; text" or "> text") back into plain lines, keeping the text. */
export function unquoteSlack(text: string): string {
  return text
    .replace(/&gt;/gi, ">")
    .replace(/^[ \t]*(?:>[ \t]?)+/gm, "");
}

const SENT_USING = /^[ \t]*\(?\s*sent\s+(?:using|with|via)\s+muse\s*\)?\s*$/i;

/** Drops the "Sent using Muse" note (also on its own line), bullets and bold/italic marks. */
export function tidyMessage(text: string): string {
  return unwrapSlack(unquoteSlack(text))
    .replace(MARKS, "")
    .split("\n")
    .filter((line) => !SENT_USING.test(line))
    .join("\n")
    .replace(new RegExp("\\(?\\s*[*_" + BT + "~]*\\s*sent\\s+(?:using|with|via)\\s+muse\\s*[*_" + BT + "~]*\\s*\\)?\\s*$", "i"), "")
    .replace(MARKS, "")
    .replace(/^[ \t]*[•·▪◦‣*-]\s+/gm, "")
    .replace(/\r/g, "");
}

type Label = "TITLE" | "COUNTRY" | "TYPE" | "DATE" | "LINK" | "SUMMARY";
// A label at the start of a line or right after "|" (with optional spaces).
const LABEL_RE = /(^|\||\n)[ \t]*(TITLE|COUNTRY|TYPE|DATE|LINK|SUMMARY)[ \t]*:[ \t]*/gi;

function splitFields(piece: string): Partial<Record<Label, string>> {
  const out: Partial<Record<Label, string>> = {};
  const hits: { label: Label; start: number; valueStart: number }[] = [];
  for (const m of piece.matchAll(LABEL_RE)) {
    hits.push({ label: m[2].toUpperCase() as Label, start: m.index ?? 0, valueStart: (m.index ?? 0) + m[0].length });
  }
  for (let i = 0; i < hits.length; i++) {
    const end = i + 1 < hits.length ? hits[i + 1].start : piece.length;
    if (out[hits[i].label] === undefined) out[hits[i].label] = piece.slice(hits[i].valueStart, end).replace(/\s*\|\s*$/, "").trim();
  }
  return out;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function kindOf(type: string): PipiKind {
  const t = type.toLowerCase();
  if (/\blaws?\b|court|ruling|bill|statut|legislat/.test(t)) return "law";
  if (/regulat|rule|guidance|policy/.test(t)) return "regulation";
  return "news";
}

export function validDate(s: string): string {
  const m = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return "";
  const d = new Date(m[0] + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === m[0] ? m[0] : "";
}

/** The first https address in the LINK field, cleaned; "" if there is none (http, javascript:, text ...). */
export function httpsLink(field: string): string {
  const m = /https:\/\/[^\s<>|"')\]]+/i.exec(field);
  if (!m) return "";
  const raw = m[0].replace(/[.,;:!?]+$/, "");
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) return "";
    return u.toString();
  } catch {
    return "";
  }
}

const SENTENCE_END = /(?<=[.!?。！？])["'”’)\]]*\s+/;

/** At most 7 sentences and 1200 characters, cut at a sentence end. */
export function trimSummary(summary: string, max = SUMMARY_MAX): string {
  const text = oneLine(summary);
  let sentences = text.split(SENTENCE_END).filter((s) => s.trim());
  if (sentences.length > 7) sentences = sentences.slice(0, 7);
  const out = sentences.join(" ").trim();
  if (out.length <= max) return out;
  const kept: string[] = [];
  let len = 0;
  for (const s of sentences) {
    const add = (kept.length ? 1 : 0) + s.length;
    if (len + add > max) break;
    kept.push(s);
    len += add;
  }
  if (kept.length) return kept.join(" ").trim();
  // A single sentence longer than the limit: cut at the last space.
  const cut = text.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), Math.floor(max * 0.6))).trim() + "…";
}

export const normTitle = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

/** Parses one or more Slack messages (already filtered to Pipi's user). */
export function parsePipiMessages(messages: string[], normalizeUrl: (u: string) => string = (u) => u): PipiParse {
  const items: PipiItem[] = [];
  let noLink = 0;
  let duplicateInRun = 0;
  const seenLinks = new Set<string>();
  const seenTitles = new Set<string>();
  for (const raw of messages) {
    const text = tidyMessage(raw ?? "");
    for (const piece of text.split(/\n[ \t]*-{3,}[ \t]*(?=\n|$)/)) {
      const f = splitFields(piece);
      if (!f.TITLE) continue; // chatter, including "No new items today."
      const title = oneLine(f.TITLE).slice(0, 140);
      if (title.length < 3) continue;
      const link = httpsLink(f.LINK ?? "");
      const summary = trimSummary(f.SUMMARY ?? "");
      if (!link || !summary) { noLink++; continue; }
      const key = normalizeUrl(link);
      const t = normTitle(title);
      if (seenLinks.has(key) || seenTitles.has(t)) { duplicateInRun++; continue; }
      seenLinks.add(key);
      seenTitles.add(t);
      items.push({
        title,
        country: oneLine(f.COUNTRY ?? "").slice(0, 60) || "Worldwide",
        kind: kindOf(f.TYPE ?? ""),
        date: validDate(f.DATE ?? ""),
        link,
        summary,
      });
    }
  }
  return { items, noLink, duplicateInRun };
}
