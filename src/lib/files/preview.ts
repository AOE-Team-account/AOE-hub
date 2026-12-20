import "server-only";

// Safe previews of uploaded documents. Nothing from the file is ever shown as
// HTML: each format is turned into plain text with RichText's few marks
// (## heading, - list, **bold**, *italic*, __underline__), which the page then
// draws as ordinary React elements. Scripts, macros, styles, pictures and
// embedded objects in the file are simply ignored.

export const PREVIEW_MAX_BYTES = 5 * 1024 * 1024;
export const PREVIEW_MAX_CHARS = 60_000;

export type PreviewKind = "txt" | "docx" | "pdf";

export function previewKindFor(name: string, mime: string): PreviewKind | null {
  const n = name.toLowerCase();
  if (mime === "text/plain" || mime === "text/markdown" || /\.(txt|md)$/.test(n)) return "txt";
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || n.endsWith(".docx")) return "docx";
  if (mime === "application/pdf" || n.endsWith(".pdf")) return "pdf";
  return null;
}

const decodeXml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");

/** Characters that would be read as formatting marks are kept as plain text. */
const quiet = (s: string) => s.replace(/([*_~[\]#>])/g, "\u200b$1");

/** A Word paragraph (w:p XML) to one line with marks. */
function docxParagraph(p: string): string {
  const style = p.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/)?.[1] ?? "";
  const isList = /<w:numPr\b/.test(p) || /^List/i.test(style);
  const heading = style.match(/^(?:Heading|Title)(\d?)$/i);
  let line = "";
  for (const r of p.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g)) {
    const run = r[1];
    const props = run.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] ?? "";
    const on = (tag: string) => new RegExp(`<w:${tag}\\b(?![^>]*w:val="(?:0|false|none)")`).test(props);
    let text = "";
    for (const piece of run.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:(tab|br)\b[^>]*\/>/g)) {
      if (piece[2] === "tab") text += "  ";
      else if (piece[2] === "br") text += "\n";
      else text += quiet(decodeXml(piece[1] ?? ""));
    }
    if (!text.trim()) { line += text; continue; }
    if (heading) { line += text; continue; }
    if (on("b")) text = `**${text}**`;
    if (on("i")) text = `*${text}*`;
    if (on("u")) text = `__${text}__`;
    line += text;
  }
  line = line.replace(/\s+$/, "");
  if (!line.trim()) return "";
  if (heading) return `${heading[1] && Number(heading[1]) >= 3 ? "###" : "##"} ${line.replace(/\n/g, " ")}`;
  if (isList) return `- ${line.replace(/\n/g, " ")}`;
  return line;
}

export async function docxToMarks(buffer: Buffer): Promise<string> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buffer);
  const doc = zip.file("word/document.xml");
  if (!doc) throw new Error("not a Word document");
  const xml = await doc.async("string");
  const body = xml.match(/<w:body>([\s\S]*)<\/w:body>/)?.[1] ?? xml;
  const out: string[] = [];
  let prevList = false;
  for (const m of body.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>|<w:p\b[^>]*\/>/g)) {
    const line = m[1] ? docxParagraph(m[1]) : "";
    const isList = line.startsWith("- ");
    // Blank lines between paragraphs, but list items stay together.
    if (out.length && !(isList && prevList)) out.push("");
    if (line) out.push(line);
    prevList = isList;
    if (out.join("\n").length > PREVIEW_MAX_CHARS) break;
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, PREVIEW_MAX_CHARS);
}

export function txtToText(buffer: Buffer): string {
  return new TextDecoder("utf-8").decode(buffer).replace(/\r/g, "").replace(/\u0000/g, "").slice(0, PREVIEW_MAX_CHARS);
}

/** File names and MIME types that can be previewed inline (shared between Server and Client Components). */
export function canPreview(label: string, mime: string): boolean {
  return (
    mime === "text/plain" ||
    mime === "text/markdown" ||
    mime === "application/pdf" ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    /\.(txt|md|docx|pdf)$/i.test(label)
  );
}
