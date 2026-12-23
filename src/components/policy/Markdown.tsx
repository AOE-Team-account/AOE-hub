import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { SafeEmailLink } from "@/components/ui/SafeEmailLink";

// A tiny, safe renderer for the policy texts: ## / ### headings, paragraphs,
// "-" lists, "|" tables, ">" notes, **bold**, *italic*, `code`,
// [text](/path or https://…), bare https://… addresses, and [[placeholders]]
// (shown highlighted: they still need an answer).
// A web address ends at Chinese characters and full-width punctuation (（https://aoe.ai/x）是…).
// Nothing is ever inserted as HTML, so machine-translated text is safe too.

const MAIL_OR_URL = /([A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})|(https:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}(?::[0-9]{1,5})?(?:\/[^\s<*[\]()'"<>\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]*)?)/g;

function linkifyPlain(part: string, keyBase: string, i: number): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  MAIL_OR_URL.lastIndex = 0;
  while ((m = MAIL_OR_URL.exec(part))) {
    if (m.index > last) out.push(<Fragment key={`${keyBase}-t${i}-${n++}`}>{part.slice(last, m.index)}</Fragment>);
    if (m[1] != null) {
      const [emailUser, emailDomain] = m[1].split("@");
      out.push(<SafeEmailLink key={`${keyBase}-m${i}-${n++}`} user={emailUser} domain={emailDomain} style={{ color: "var(--accent-link)" }} />);
    } else {
      let url = m[2];
      let trail = "";
      while (url.length > "https://x.y".length && /[.,;:!?]$/.test(url)) {
        trail = url.slice(-1) + trail;
        url = url.slice(0, -1);
      }
      out.push(<a key={`${keyBase}-u${i}-${n++}`} href={url} rel="noopener noreferrer" target="_blank" style={{ color: "var(--accent-link)" }}>{url}</a>);
      if (trail) out.push(<Fragment key={`${keyBase}-p${i}-${n++}`}>{trail}</Fragment>);
    }
    last = m.index + m[0].length;
  }
  if (last < part.length) out.push(<Fragment key={`${keyBase}-t${i}-${n}`}>{part.slice(last)}</Fragment>);
  return out.length ? out : [<Fragment key={`${keyBase}-t${i}-0`}>{part}</Fragment>];
}

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  // Bold is matched before italic so **bold** is not treated as two italic stars.
  const re = /\[\[([^\]]+)\]\]|\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}-${n++}`;
    if (m[1] != null) out.push(<mark key={key} className="policy-todo">{linkifyPlain(m[1], key, 0)}</mark>);
    else if (m[2] != null) out.push(<strong key={key}>{linkifyPlain(m[2], key, 0)}</strong>);
    else if (m[3] != null) out.push(<em key={key}>{linkifyPlain(m[3], key, 0)}</em>);
    else if (m[4] != null) out.push(<code key={key}>{linkifyPlain(m[4], key, 0)}</code>);
    else {
      const href = m[6];
      const mailtoMatch = /^mailto:([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})$/i.exec(href);
      if (mailtoMatch) {
        const labelHasEmail = /@/.test(m[5]);
        out.push(
          <SafeEmailLink key={key} user={mailtoMatch[1]} domain={mailtoMatch[2]} style={{ color: "var(--accent-link)" }}>
            {labelHasEmail ? undefined : m[5]}
          </SafeEmailLink>
        );
      } else if (/^\/[^/]/.test(href) || href === "/") out.push(<Link key={key} href={href} style={{ color: "var(--accent-link)" }}>{linkifyPlain(m[5], key, 0)}</Link>);
      else if (/^https:\/\//.test(href)) out.push(<a key={key} href={href} rel="noopener noreferrer" target="_blank" style={{ color: "var(--accent-link)" }}>{linkifyPlain(m[5], key, 0)}</a>);
      else out.push(...linkifyPlain(m[5], key, 0));
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  // Bare email addresses and https://… URLs become links. Other schemes are ignored.
  return out.flatMap<ReactNode>((part, i) =>
    typeof part !== "string" ? [part] : linkifyPlain(part, keyBase, i)
  );
}

const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const key = `b${k++}`;
    const h = line.match(/^(#{2,3})\s+(.*)$/);
    if (h) {
      // Numbered sections ("## 7. AI services") get a stable anchor, section-7, the same in every language.
      const num = h[2].match(/^(\d+)\./)?.[1];
      blocks.push(h[1].length === 2 ? <h2 key={key} id={num ? `section-${num}` : undefined} className="policy-h2">{inline(h[2], key)}</h2> : <h3 key={key} className="policy-h3">{inline(h[2], key)}</h3>);
      i++;
    } else if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ""));
      blocks.push(<ul key={key} className="policy-list">{items.map((it, j) => <li key={j}>{inline(it, `${key}-${j}`)}</li>)}</ul>);
    } else if (line.trim().startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(cells(lines[i]));
        i++;
      }
      const [head, ...body] = rows;
      blocks.push(
        <div key={key} className="policy-table-wrap">
          <table className="policy-table">
            <thead><tr>{head.map((c, j) => <th key={j}>{inline(c, `${key}h${j}`)}</th>)}</tr></thead>
            <tbody>{body.map((r, j) => <tr key={j}>{r.map((c, l) => <td key={l} data-label={head?.[l]?.replace(/[*`]/g, "").trim() || undefined}>{inline(c, `${key}-${j}-${l}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    } else if (line.startsWith(">")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) quote.push(lines[i++].replace(/^>\s?/, ""));
      blocks.push(<blockquote key={key} className="policy-note">{inline(quote.join(" "), key)}</blockquote>);
    } else {
      const para: string[] = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !/^(#{2,3}\s|\s*[-*]\s|\||>)/.test(lines[i])) para.push(lines[i++]);
      blocks.push(<p key={key} className="policy-p">{inline(para.join(" "), key)}</p>);
    }
  }
  return <>{blocks}</>;
}
