"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TextStyle, Color, FontSize } from "@tiptap/extension-text-style";
import Highlight from "@tiptap/extension-highlight";
import TextAlign from "@tiptap/extension-text-align";
import { useLanguage } from "@/contexts/LanguageContext";
import { tidyPastedHtml } from "@/lib/html/paste";

// The formatting editor (Tiptap, Dec 17, 2026). What you see while writing is what everyone sees:
// the text box uses the same "rich-html" look as the finished post. It hands back HTML; the hub's
// server cleans it with the same allowlist (src/lib/html/sanitize.ts) before saving, and again
// before showing it, so nothing outside the allowlist ever reaches a reader.

export const FONT_SIZES = [
  { value: "", key: "editor.sizeNormal" },
  { value: "14px", key: "editor.sizeSmall" },
  { value: "20px", key: "editor.sizeLarge" },
  { value: "26px", key: "editor.sizeXL" },
] as const;
export const TEXT_COLORS = ["#1f2933", "#b5471f", "#c0392b", "#2e7d32", "#1565c0", "#6a1b9a"];
export const HIGHLIGHTS = ["#fff59d", "#c8e6c9", "#bbdefb", "#f8bbd0", "#ffe0b2"];

const LINK_OK = /^(?:https:\/\/[^\s]+|mailto:[^\s@]+@[^\s@]+)$/i;

type Props = {
  id?: string;
  /** HTML to start from (old posts: run markdownToHtml first). */
  value: string;
  onChange: (html: string, text: string) => void;
  placeholder?: string;
  minHeight?: number;
  /** Plain-text limit, shown as an always-visible live counter under the box. */
  maxChars?: number;
  /** Show only text formatting (no headings, lists or alignment), for short boxes. */
  compact?: boolean;
  /** id of the visible <label> that names this editor (a <label for> cannot name a contenteditable box). */
  labelledBy?: string;
  /** Lets the form read what is in the editor right now when it saves. */
  apiRef?: RefObject<HtmlEditorHandle | null>;
};

export type HtmlEditorHandle = {
  /** The editor's current HTML ("" when empty), even if the last change was not reported yet. */
  getHtml: () => string;
  getText: () => string;
};

export function HtmlEditor({ id, value, onChange, placeholder, minHeight = 160, maxChars, compact = false, labelledBy, apiRef }: Props) {
  const [chars, setChars] = useState(0);
  const changeRef = useRef(onChange);
  const lastEmittedRef = useRef(value || "");
  useEffect(() => { changeRef.current = onChange; }, [onChange]);

  const editor = useEditor({
    immediatelyRender: false,
    injectCSS: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        code: false,
        codeBlock: false,
        horizontalRule: false,
        link: {
          openOnClick: false,
          autolink: true,
          defaultProtocol: "https",
          protocols: ["https", "mailto"],
          isAllowedUri: (url) => LINK_OK.test(url),
          HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
        },
      }),
      TextStyle,
      Color,
      FontSize,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ["heading", "paragraph"], alignments: ["left", "center", "right"] }),
    ],
    content: value || "",
    editorProps: {
      attributes: {
        class: "rich-html wysi-content",
        ...(id ? { id } : {}),
        ...(labelledBy ? { "aria-labelledby": labelledBy } : {}),
        role: "textbox",
        "aria-multiline": "true",
        ...(placeholder ? { "aria-label": placeholder } : {}),
      },
      transformPastedHTML: tidyPastedHtml,
    },
    onCreate: ({ editor: e }) => {
      setChars(e.getText().length);
      // Tell the form what the editor really holds at the start (it may tidy the saved HTML).
      const html = e.isEmpty ? "" : e.getHTML();
      if (html !== (value || "")) {
        lastEmittedRef.current = html;
        changeRef.current(html, e.getText({ blockSeparator: "\n" }));
      }
    },
    onUpdate: ({ editor: e }) => {
      const text = e.getText({ blockSeparator: "\n" });
      const html = e.isEmpty ? "" : e.getHTML();
      lastEmittedRef.current = html;
      setChars(text.length);
      changeRef.current(html, text);
    },
  });

  // Sync external value changes (e.g. clearing a form or loading a different item to edit)
  // without touching the selection while the user is typing (no cursor jumps).
  useEffect(() => {
    if (!editor) return;
    const incoming = value || "";
    if (incoming === lastEmittedRef.current) return;
    lastEmittedRef.current = incoming;
    if (incoming === "") {
      if (!editor.isEmpty) editor.commands.clearContent(false);
    } else if (editor.getHTML() !== incoming) {
      editor.commands.setContent(incoming, { emitUpdate: false });
    }
  }, [editor, value]);

  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {
    getHtml: () => (!editor || editor.isDestroyed ? value || "" : editor.isEmpty ? "" : editor.getHTML()),
    getText: () => (!editor || editor.isDestroyed ? "" : editor.getText({ blockSeparator: "\n" })),
    };
    return () => { apiRef.current = null; };
  }, [apiRef, editor, value]);

  const empty = useEditorState({ editor, selector: (s) => (s.editor ? s.editor.isEmpty : true) });

  return (
    <div className="wysi">
      {editor && <Toolbar editor={editor} compact={compact} />}
      <div style={{ position: "relative" }}>
        {empty && placeholder && <div className="wysi-placeholder" aria-hidden="true">{placeholder}</div>}
        <EditorContent editor={editor} style={{ minHeight }} className="wysi-box" />
      </div>
      {/* Always visible (Dec 21, 2026): before, the counter only appeared after 80% of the limit. */}
      {maxChars ? (
        <p className="tiny muted wysi-count" aria-live="polite" style={{ margin: "4px 0 0", textAlign: "right", ...(chars > maxChars ? { color: "#b5471f" } : {}) }}>{chars} / {maxChars}</p>
      ) : null}
    </div>
  );
}

function Toolbar({ editor, compact }: { editor: Editor; compact: boolean }) {
  const { t } = useLanguage();
  const [panel, setPanel] = useState<null | "color" | "link">(null);
  const [linkUrl, setLinkUrl] = useState("https://");
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      link: e.isActive("link"),
      left: e.isActive({ textAlign: "left" }),
      center: e.isActive({ textAlign: "center" }),
      right: e.isActive({ textAlign: "right" }),
      size: (e.getAttributes("textStyle").fontSize as string | undefined) ?? "",
      color: (e.getAttributes("textStyle").color as string | undefined) ?? "",
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });

  // Buttons act on mousedown with preventDefault, so the selection and the cursor stay where they were.
  const keep = (e: React.MouseEvent) => e.preventDefault();
  const chain = () => editor.chain().focus();
  const btn = (key: string, label: React.ReactNode, title: string, active: boolean, run: () => void, extra?: React.CSSProperties, disabled = false) => (
    <button key={key} type="button" className={"wysi-btn" + (active ? " is-on" : "")} title={title} aria-label={title} aria-pressed={active} disabled={disabled} onMouseDown={keep} onClick={run} style={extra}>
      {label}
    </button>
  );
  const block = s.h2 ? "h2" : s.h3 ? "h3" : "p";

  // Turning a list OFF turns the WHOLE list back into plain paragraphs, like Word and Pages.
  // (Tiptap's own toggle only lifts the item the cursor is in, so with the cursor in the last
  // bullet that bullet jumped out and the other bullets stayed a list.) Turning a list ON is unchanged.
  function toggleList(kind: "bulletList" | "orderedList") {
    const toggle = (c: ReturnType<typeof chain>) => (kind === "bulletList" ? c.toggleBulletList() : c.toggleOrderedList());
    if (!editor.isActive(kind)) { toggle(chain()).run(); return; }
    const { $from } = editor.state.selection;
    let depth = $from.depth;
    while (depth > 0 && $from.node(depth).type.name !== kind) depth--;
    if (depth === 0) { toggle(chain()).run(); return; }
    const start = $from.before(depth);
    const end = $from.after(depth);
    toggle(chain().setTextSelection({ from: start + 1, to: end - 1 })).run();
  }

  function addLink() {
    const url = linkUrl.trim();
    if (!LINK_OK.test(url)) return;
    const { empty } = editor.state.selection;
    if (empty) chain().insertContent({ type: "text", text: url.replace(/^mailto:/i, ""), marks: [{ type: "link", attrs: { href: url } }] }).run();
    else chain().extendMarkRange("link").setLink({ href: url }).run();
    setPanel(null);
  }

  return (
    <div className="wysi-bar">
      <div className="wysi-toolbar" role="toolbar" aria-label={t("editor.toolbar")}>
        {btn("clear", <span style={{ fontSize: 12, fontWeight: 600 }}>T<sub>x</sub></span>, t("editor.clearFormat"), false, () => chain().unsetAllMarks().clearNodes().run())}
        <span className="wysi-sep" aria-hidden="true" />
        {!compact && (
          <select className="wysi-select" aria-label={t("editor.heading")} value={block} onChange={(e) => {
            const v = e.target.value;
            if (v === "p") chain().setParagraph().run();
            else chain().setHeading({ level: v === "h2" ? 2 : 3 }).run();
          }}>
            <option value="p">{t("editor.paragraph")}</option>
            <option value="h2">{t("editor.heading")}</option>
            <option value="h3">{t("editor.subheading")}</option>
          </select>
        )}
        <select className="wysi-select" aria-label={t("editor.size")} value={s.size} onChange={(e) => {
          const v = e.target.value;
          if (v) chain().setFontSize(v).run(); else chain().unsetFontSize().run();
        }}>
          {FONT_SIZES.map((f) => <option key={f.value} value={f.value}>{t(f.key)}</option>)}
        </select>
        <span className="wysi-sep" aria-hidden="true" />
        {btn("b", <b>B</b>, t("editor.bold"), s.bold, () => chain().toggleBold().run())}
        {btn("i", <i>I</i>, t("editor.italic"), s.italic, () => chain().toggleItalic().run())}
        {btn("u", <u>U</u>, t("editor.underline"), s.underline, () => chain().toggleUnderline().run())}
        {btn("s", <s>S</s>, t("editor.strike"), s.strike, () => chain().toggleStrike().run())}
        {btn("color", <span className="wysi-color-icon" style={{ borderBottomColor: s.color || "currentColor" }}>A</span>, t("editor.color"), panel === "color", () => setPanel(panel === "color" ? null : "color"))}
        {!compact && <span className="wysi-sep" aria-hidden="true" />}
        {!compact && btn("left", <AlignIcon side="left" />, t("editor.alignLeft"), s.left, () => chain().setTextAlign("left").run())}
        {!compact && btn("center", <AlignIcon side="center" />, t("editor.alignCenter"), s.center, () => chain().setTextAlign("center").run())}
        {!compact && btn("right", <AlignIcon side="right" />, t("editor.alignRight"), s.right, () => chain().setTextAlign("right").run())}
        {!compact && <span className="wysi-sep" aria-hidden="true" />}
        {!compact && btn("ul", "•", t("editor.bullets"), s.bullet, () => toggleList("bulletList"), { fontSize: 20 })}
        {!compact && btn("ol", "1.", t("editor.numbers"), s.ordered, () => toggleList("orderedList"))}
        {!compact && btn("q", "❝", t("editor.quote"), s.quote, () => chain().toggleBlockquote().run())}
        {btn("link", "🔗", t("editor.link"), s.link || panel === "link", () => {
          if (s.link) { chain().extendMarkRange("link").unsetLink().run(); return; }
          setLinkUrl("https://");
          setPanel(panel === "link" ? null : "link");
        })}
        {btn("undo", "↶", t("editor.undo"), false, () => chain().undo().run(), undefined, !s.canUndo)}
        {btn("redo", "↷", t("editor.redo"), false, () => chain().redo().run(), undefined, !s.canRedo)}
      </div>

      {panel === "color" && (
        <div className="wysi-panel" role="group" aria-label={t("editor.color")}>
          <span className="tiny">{t("editor.textColor")}</span>
          <span className="wysi-swatches">
            {TEXT_COLORS.map((c) => (
              <button key={c} type="button" className="wysi-swatch" style={{ background: c }} title={c} aria-label={t("editor.textColor") + " " + c} onMouseDown={keep} onClick={() => chain().setColor(c).run()} />
            ))}
            <input type="color" className="wysi-picker" aria-label={t("editor.pickColor")} defaultValue="#1f2933" onChange={(e) => chain().setColor(e.target.value).run()} />
            <button type="button" className="wysi-btn" onMouseDown={keep} onClick={() => chain().unsetColor().run()}>{t("editor.clear")}</button>
          </span>
          <span className="tiny">{t("editor.highlight")}</span>
          <span className="wysi-swatches">
            {HIGHLIGHTS.map((c) => (
              <button key={c} type="button" className="wysi-swatch" style={{ background: c }} title={c} aria-label={t("editor.highlight") + " " + c} onMouseDown={keep} onClick={() => chain().setHighlight({ color: c }).run()} />
            ))}
            <input type="color" className="wysi-picker" aria-label={t("editor.pickHighlight")} defaultValue="#fff59d" onChange={(e) => chain().setHighlight({ color: e.target.value }).run()} />
            <button type="button" className="wysi-btn" onMouseDown={keep} onClick={() => chain().unsetHighlight().run()}>{t("editor.clear")}</button>
          </span>
        </div>
      )}

      {panel === "link" && (
        <div className="wysi-panel row wrap" style={{ gap: 6 }}>
          <input
            type="url"
            aria-label={t("editor.linkAddress")}
            placeholder={t("editor.linkAddress")}
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addLink(); } if (e.key === "Escape") setPanel(null); }}
            style={{ flex: "1 1 200px", width: "auto" }}
            autoFocus
          />
          <button type="button" className="wysi-btn" onClick={addLink} disabled={!LINK_OK.test(linkUrl.trim())}>{t("editor.link")}</button>
          <button type="button" className="wysi-btn" onClick={() => setPanel(null)}>{t("common.cancel")}</button>
        </div>
      )}
    </div>
  );
}

function AlignIcon({ side }: { side: "left" | "center" | "right" }) {
  const rows = [16, 10, 16, 10];
  return (
    <svg width="18" height="16" viewBox="0 0 18 16" aria-hidden="true">
      {rows.map((w, i) => {
        const x = side === "left" ? 1 : side === "right" ? 17 - w : (18 - w) / 2;
        return <rect key={i} x={x} y={1 + i * 4} width={w} height="2" rx="1" fill="currentColor" />;
      })}
    </svg>
  );
}
