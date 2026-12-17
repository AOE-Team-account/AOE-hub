import { Fragment, type ReactNode } from "react";

// Safe formatting for what members write (posts, file descriptions). The text is
// stored as plain text with a few simple marks, and drawn here as React elements:
// NOTHING is ever inserted as HTML, so a post cannot carry a script, a style or a
// hidden frame. Marks understood:
//   ## Heading / ### Smaller heading      - item / * item (bullet list)
//   1. item (numbered list)               > quote
//   **bold**  *italic*  __underline__  ~~strike~~   [text](https://…)
//   [small]smaller text[/small]   [large]larger text[/large]   (text size, Dec 17, 2026)
// Bare https:// addresses become links. Single line breaks are kept, so text that
// was typed (or pasted) with line breaks looks the way it was written.

const URL_RE = /(https:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}(?::[0-9]{1,5})?(?:\/[^\s<>()'"\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]*)?)/g;
const LINK_STYLE = { color: "var(--accent-link)" } as const;

function linkify(part: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  let m: RegExpExecArray | null;
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(part))) {
    if (m.index > last) out.push(<Fragment key={`${key}t${n++}`}>{part.slice(last, m.index)}</Fragment>);
    let url = m[1];
    let trail = "";
    while (url.length > 11 && /[.,;:!?]$/.test(url)) { trail = url.slice(-1) + trail; url = url.slice(0, -1); }
    out.push(<a key={`${key}u${n++}`} href={url} rel="nofollow ugc noopener noreferrer" target="_blank" style={LINK_STYLE}>{url}</a>);
    if (trail) out.push(<Fragment key={`${key}p${n++}`}>{trail}</Fragment>);
    last = m.index + m[0].length;
  }
  if (last < part.length) out.push(<Fragment key={`${key}t${n}`}>{part.slice(last)}</Fragment>);
  return out;
}

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\[(small|large)\]([^\n]+?)\[\/\1\]|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|\[([^\]\n]+)\]\((https:\/\/[^)\s]+)\)/g;
  let last = 0;
  let n = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(...linkify(text.slice(last, m.index), `${key}-${n++}`));
    const k = `${key}-${n++}`;
    if (m[1] != null) out.push(<span key={k} style={{ fontSize: m[1] === "small" ? "0.85em" : "1.3em" }}>{inline(m[2], k)}</span>);
    else if (m[3] != null) out.push(<strong key={k}>{inline(m[3], k)}</strong>);
    else if (m[4] != null) out.push(<u key={k}>{inline(m[4], k)}</u>);
    else if (m[5] != null) out.push(<s key={k}>{inline(m[5], k)}</s>);
    else if (m[6] != null) out.push(<em key={k}>{inline(m[6], k)}</em>);
    else out.push(<a key={k} href={m[8]} rel="nofollow ugc noopener noreferrer" target="_blank" style={LINK_STYLE}>{m[7]}</a>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...linkify(text.slice(last), `${key}-${n}`));
  return out;
}

/** Lines of one paragraph, joined with real line breaks. */
function lines(parts: string[], key: string): ReactNode[] {
  return parts.flatMap((p, i) => (i === 0 ? inline(p, `${key}l${i}`) : [<br key={`${key}br${i}`} />, ...inline(p, `${key}l${i}`)]));
}

const BULLET = /^\s*[-*•]\s+/;
const NUMBER = /^\s*\d{1,3}[.)]\s+/;
const HEADING = /^(#{1,3})\s+(.*)$/;

export function RichText({ text, className, style }: { text: string; className?: string; style?: React.CSSProperties }) {
  const src = (text ?? "").replace(/\r/g, "").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < src.length) {
    const line = src[i];
    if (!line.trim()) { i++; continue; }
    const key = `r${k++}`;
    const h = line.match(HEADING);
    if (h) {
      const size = h[1].length <= 2 ? "1.15em" : "1.04em";
      blocks.push(<p key={key} role="heading" aria-level={h[1].length <= 2 ? 3 : 4} style={{ fontWeight: 600, fontSize: size, margin: "10px 0 4px" }}>{inline(h[2], key)}</p>);
      i++;
    } else if (BULLET.test(line)) {
      const items: string[] = [];
      while (i < src.length && BULLET.test(src[i])) items.push(src[i++].replace(BULLET, ""));
      blocks.push(<ul key={key} style={{ margin: "4px 0 8px", paddingInlineStart: 22 }}>{items.map((it, j) => <li key={j}>{inline(it, `${key}-${j}`)}</li>)}</ul>);
    } else if (NUMBER.test(line)) {
      const items: string[] = [];
      const first = Number(line.match(/\d+/)?.[0] ?? 1);
      while (i < src.length && NUMBER.test(src[i])) items.push(src[i++].replace(NUMBER, ""));
      blocks.push(<ol key={key} start={first} style={{ margin: "4px 0 8px", paddingInlineStart: 26 }}>{items.map((it, j) => <li key={j}>{inline(it, `${key}-${j}`)}</li>)}</ol>);
    } else if (/^\s*>/.test(line)) {
      const q: string[] = [];
      while (i < src.length && /^\s*>/.test(src[i])) q.push(src[i++].replace(/^\s*>\s?/, ""));
      blocks.push(<blockquote key={key} style={{ margin: "6px 0", paddingInlineStart: 12, borderInlineStart: "3px solid var(--border, #ccc)", opacity: 0.9 }}>{lines(q, key)}</blockquote>);
    } else {
      const para: string[] = [line];
      i++;
      while (i < src.length && src[i].trim() && !HEADING.test(src[i]) && !BULLET.test(src[i]) && !NUMBER.test(src[i]) && !/^\s*>/.test(src[i])) para.push(src[i++]);
      blocks.push(<p key={key} style={{ margin: "0 0 8px" }}>{lines(para, key)}</p>);
    }
  }
  return <div className={"rich-text" + (className ? " " + className : "")} style={style}>{blocks}</div>;
}

/**
 * Formatted text written with the editor (Dec 17, 2026). The HTML MUST already have been
 * cleaned on the server with cleanHtml (src/lib/html/sanitize.ts); the data layer does that
 * every time a post is read, so only allowlisted tags, styles and https/mailto links get here.
 */
export function RichHtml({ html, className, style }: { html: string; className?: string; style?: React.CSSProperties }) {
  return <div className={"rich-html" + (className ? " " + className : "")} style={style} dangerouslySetInnerHTML={{ __html: html }} />;
}
