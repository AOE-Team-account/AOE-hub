"use client";

import { useRef, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { RichText } from "@/components/ui/RichText";

// A text box with simple formatting buttons (bold, italic, underline, strike, text size, heading,
// lists, quote, link) and a Preview. The buttons only add the small marks that
// RichText understands, so what is saved is still plain text and is shown to
// everyone exactly as the Preview shows it. Nothing pasted is kept as HTML.
type Wrap = { before: string; after: string; line?: false } | { prefix: string; line: true };

export function RichTextEditor({
  value, onChange, placeholder, minHeight = 140, maxLength, id,
}: { value: string; onChange: (v: string) => void; placeholder?: string; minHeight?: number; maxLength?: number; id?: string }) {
  const { t } = useLanguage();
  const box = useRef<HTMLTextAreaElement | null>(null);
  const [preview, setPreview] = useState(false);
  // The link button opens a small box under the toolbar instead of a browser prompt.
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("https://");
  const savedSel = useRef<{ start: number; end: number } | null>(null);

  function apply(w: Wrap) {
    const el = box.current;
    if (!el) return;
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    let next: string;
    let selStart: number;
    let selEnd: number;
    if (w.line) {
      // Add the mark at the start of every selected line.
      // A selection that begins right after a line break (or ends with one)
      // must not pull in the line before (or after).
      let from = start;
      let to = end;
      while (from < to && value[from] === "\n") from++;
      while (to > from && value[to - 1] === "\n") to--;
      const lineStart = from > 0 ? value.lastIndexOf("\n", from - 1) + 1 : 0;
      const block = value.slice(lineStart, to) || "";
      const marked = block.split("\n").map((l, i) => (w.prefix === "1. " ? `${i + 1}. ` : w.prefix) + l).join("\n");
      next = value.slice(0, lineStart) + marked + value.slice(to);
      selStart = lineStart;
      selEnd = lineStart + marked.length;
    } else {
      const inner = value.slice(start, end) || t("editor.sample");
      next = value.slice(0, start) + w.before + inner + w.after + value.slice(end);
      selStart = start + w.before.length;
      selEnd = selStart + inner.length;
    }
    if (maxLength && next.length > maxLength) return;
    onChange(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(selStart, selEnd); });
  }

  function link() {
    const el = box.current;
    savedSel.current = el ? { start: el.selectionStart ?? value.length, end: el.selectionEnd ?? value.length } : null;
    setLinkUrl("https://");
    setLinkOpen((o) => !o);
  }

  function addLink() {
    const url = linkUrl.trim();
    if (!/^https:\/\/[^\s)]+$/.test(url)) return;
    const el = box.current;
    if (el && savedSel.current) el.setSelectionRange(savedSel.current.start, savedSel.current.end);
    setLinkOpen(false);
    apply({ before: "[", after: `](${url})` });
  }

  // Static list (no functions that touch the text box), so nothing reads the ref while drawing.
  const tools: { key: string; label: string; title: string; style?: React.CSSProperties }[] = [
    { key: "b", label: "B", title: t("editor.bold"), style: { fontWeight: 700 } },
    { key: "i", label: "I", title: t("editor.italic"), style: { fontStyle: "italic" } },
    { key: "u", label: "U", title: t("editor.underline"), style: { textDecoration: "underline" } },
    { key: "s", label: "S", title: t("editor.strike"), style: { textDecoration: "line-through" } },
    { key: "h", label: "H", title: t("editor.heading") },
    { key: "ul", label: "•", title: t("editor.bullets") },
    { key: "ol", label: "1.", title: t("editor.numbers") },
    { key: "q", label: "❝", title: t("editor.quote") },
    { key: "a", label: "🔗", title: t("editor.link") },
  ];
  function runTool(key: string) {
    if (key === "b") apply({ before: "**", after: "**" });
    else if (key === "i") apply({ before: "*", after: "*" });
    else if (key === "u") apply({ before: "__", after: "__" });
    else if (key === "s") apply({ before: "~~", after: "~~" });
    else if (key === "h") apply({ prefix: "## ", line: true });
    else if (key === "small") apply({ before: "[small]", after: "[/small]" });
    else if (key === "large") apply({ before: "[large]", after: "[/large]" });
    else if (key === "ul") apply({ prefix: "- ", line: true });
    else if (key === "ol") apply({ prefix: "1. ", line: true });
    else if (key === "q") apply({ prefix: "> ", line: true });
    else if (key === "a") link();
  }

  return (
    <div>
      <div className="row wrap editor-toolbar" role="toolbar" aria-label={t("editor.toolbar")} style={{ gap: 4, marginBottom: 6 }}>
        {tools.map((b) => (
          <button key={b.key} type="button" className="btn small" title={b.title} aria-label={b.title} disabled={preview} onClick={() => runTool(b.key)} style={{ minWidth: 34, ...b.style }}>{b.label}</button>
        ))}
        <select
          className="btn small"
          aria-label={t("editor.size")}
          title={t("editor.size")}
          value=""
          disabled={preview}
          onChange={(e) => { if (e.target.value) runTool(e.target.value); }}
          style={{ minWidth: 34 }}
        >
          <option value="">{t("editor.size")}</option>
          <option value="small">{t("editor.sizeSmall")}</option>
          <option value="large">{t("editor.sizeLarge")}</option>
        </select>
        <button type="button" className={`btn small${preview ? " active" : ""}`} aria-pressed={preview} onClick={() => setPreview((p) => !p)} style={{ marginInlineStart: "auto" }}>
          {preview ? t("editor.write") : t("editor.preview")}
        </button>
      </div>
      {linkOpen && !preview && (
        <div className="row wrap" style={{ gap: 6, marginBottom: 6 }}>
          <input
            type="url"
            aria-label={t("editor.linkPrompt")}
            placeholder={t("editor.linkPrompt")}
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addLink(); } if (e.key === "Escape") setLinkOpen(false); }}
            style={{ flex: "1 1 200px", width: "auto" }}
            autoFocus
          />
          <button type="button" className="btn small" onClick={addLink} disabled={!/^https:\/\/[^\s)]+$/.test(linkUrl.trim())}>{t("editor.link")}</button>
          <button type="button" className="btn small" onClick={() => setLinkOpen(false)}>{t("common.cancel")}</button>
        </div>
      )}
      {preview ? (
        <div className="card" style={{ minHeight, margin: 0 }}>
          {value.trim() ? <RichText text={value} className="muted" /> : <p className="tiny">{t("editor.nothing")}</p>}
        </div>
      ) : (
        <textarea id={id} ref={box} placeholder={placeholder} style={{ minHeight }} value={value} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} />
      )}
      <p className="tiny" style={{ marginTop: 4 }}>{t("editor.help")}</p>
    </div>
  );
}
