// Turns an old post's simple marks (the ones RichText understands) into editor HTML, so an old
// post opens in the formatting editor looking the way it was shown. Safe for the browser: no
// libraries, and every piece of text is escaped. The server cleans whatever is saved anyway.

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const URL_RE = /(https:\/\/[^\s<>()'"]+)/g;

function linkify(s: string): string {
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(s))) {
    let url = m[1];
    let trail = "";
    while (url.length > 9 && /[.,;:!?]$/.test(url)) { trail = url.slice(-1) + trail; url = url.slice(0, -1); }
    out += esc(s.slice(last, m.index)) + '<a href="' + esc(url) + '">' + esc(url) + "</a>" + esc(trail);
    last = m.index + m[0].length;
  }
  return out + esc(s.slice(last));
}

function inline(text: string): string {
  const re = /\[(small|large)\]([^\n]+?)\[\/\1\]|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|\[([^\]\n]+)\]\((https:\/\/[^)\s]+)\)/g;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out += linkify(text.slice(last, m.index));
    if (m[1] != null) out += '<span style="font-size: ' + (m[1] === "small" ? "0.85em" : "1.3em") + '">' + inline(m[2]) + "</span>";
    else if (m[3] != null) out += "<strong>" + inline(m[3]) + "</strong>";
    else if (m[4] != null) out += "<u>" + inline(m[4]) + "</u>";
    else if (m[5] != null) out += "<s>" + inline(m[5]) + "</s>";
    else if (m[6] != null) out += "<em>" + inline(m[6]) + "</em>";
    else out += '<a href="' + esc(m[8]) + '">' + esc(m[7]) + "</a>";
    last = m.index + m[0].length;
  }
  return out + linkify(text.slice(last));
}

const BULLET = /^\s*[-*•]\s+/;
const NUMBER = /^\s*\d{1,3}[.)]\s+/;
const HEADING = /^(#{1,3})\s+(.*)$/;
const QUOTE = /^\s*>/;

/** Old marks to editor HTML. */
export function markdownToHtml(text: string): string {
  const src = (text ?? "").replace(/\r/g, "").split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < src.length) {
    const line = src[i];
    if (!line.trim()) { i++; continue; }
    const h = line.match(HEADING);
    if (h) {
      const tag = h[1].length <= 2 ? "h2" : "h3";
      out.push("<" + tag + ">" + inline(h[2]) + "</" + tag + ">");
      i++;
    } else if (BULLET.test(line)) {
      const items: string[] = [];
      while (i < src.length && BULLET.test(src[i])) items.push("<li><p>" + inline(src[i++].replace(BULLET, "")) + "</p></li>");
      out.push("<ul>" + items.join("") + "</ul>");
    } else if (NUMBER.test(line)) {
      const items: string[] = [];
      while (i < src.length && NUMBER.test(src[i])) items.push("<li><p>" + inline(src[i++].replace(NUMBER, "")) + "</p></li>");
      out.push("<ol>" + items.join("") + "</ol>");
    } else if (QUOTE.test(line)) {
      const q: string[] = [];
      while (i < src.length && QUOTE.test(src[i])) q.push(inline(src[i++].replace(/^\s*>\s?/, "")));
      out.push("<blockquote><p>" + q.join("<br>") + "</p></blockquote>");
    } else {
      const para: string[] = [inline(line)];
      i++;
      while (i < src.length && src[i].trim() && !HEADING.test(src[i]) && !BULLET.test(src[i]) && !NUMBER.test(src[i]) && !QUOTE.test(src[i])) para.push(inline(src[i++]));
      out.push("<p>" + para.join("<br>") + "</p>");
    }
  }
  return out.join("");
}
