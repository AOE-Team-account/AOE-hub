// Short plain-text previews for board cards and pinned lists (Dec 17, 2026).
// The stored text uses the small marks that RichText understands; a preview
// shows the words only, with those marks removed.

/** Remove the simple formatting marks, leaving plain words. */
export function stripMarks(text: string): string {
  return (text ?? "")
    .replace(/\r\n?/g, "\n")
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
