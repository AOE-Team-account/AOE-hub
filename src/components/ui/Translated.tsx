"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { LANGUAGE_NAMES, isStaticLanguage } from "@/lib/i18n/strings";
import { requestTranslation, peek, toggleOriginal, useShowOriginal, type ContentResult } from "@/lib/i18n/content-client";
import { guessScript, looksEnglish } from "@/lib/translate/detect";
import { scriptContradictsLanguage } from "@/lib/translate/quality";
import { RichText, RichHtml } from "@/components/ui/RichText";
import { useAuth } from "@/contexts/AuthContext";
import { previewText, stripLeadingLinkLabel } from "@/lib/text/preview";

type Tag = "p" | "span" | "div";

function languageLabel(code: string, ui: string): string {
  if (isStaticLanguage(code)) return LANGUAGE_NAMES[code];
  try {
    return new Intl.DisplayNames([ui], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * Text written by a member, shown in the reader's language when it was
 * written in another. Nothing shows while it works (the original is there
 * first); when it is already in the reader's language nothing is added at all.
 * Several fields of one item share one "Show original" switch; only the field
 * with `note` draws the "Translated from …" line, which also says the
 * translation is by machine and may contain mistakes. Texts without a note
 * line can ask for a small `marker` instead.
 */
export function Translated({
  type, id, field, text, as: Tag = "p", className, style, note = false, marker = false, rich = false, toggle = false, previewWords, html, wrapBody, initialResult, initialLang, transform, onTranslated,
}: {
  type: "experience-post" | "file" | "comment" | "notice" | "notification" | "appeal" | "key-help";
  id: string;
  field: string;
  text: string;
  as?: Tag;
  className?: string;
  style?: React.CSSProperties;
  note?: boolean;
  /** For short texts with no note line (notifications, notices): a small "(machine-translated)" mark after a translation. */
  marker?: boolean;
  /** Short lists with no note line (profile lists, pinned area): a small "Show original" / "Show translation" switch under a translation. */
  toggle?: boolean;
  /** Draw the text with its formatting (bold, lists, headings …), safely: see RichText. */
  rich?: boolean;
  /** Board cards and pinned lists: show plain words only (marks removed), at most this many words, cut to a few lines. */
  previewWords?: number;
  /** Editor formatting (migration 55), ALREADY CLEANED on the server. Shown instead of the plain text,
   *  except while a machine translation (plain text, drawn with RichText) is on screen. */
  html?: string;
  /** Kept so existing pages can still pass it; the "Translate" button now covers the paused case. */
  noteWhenPaused?: boolean;
  /** Optional wrapper around just the rendered text/HTML (e.g. CommentBody fold), keeping the translation note visible. */
  wrapBody?: (node: React.ReactNode) => React.ReactNode;
  /** Server-preloaded cached translation result so the first paint has zero language flash. */
  initialResult?: ContentResult;
  /** Language that initialResult was preloaded for. */
  initialLang?: string;
  /** Optional transform applied to a machine-translated string before rendering (e.g. splitting title/body). */
  transform?: (translated: string) => string;
  /** Tells the card which translated title is shown, so its body preview can drop a repeated title. */
  onTranslated?: (lang: string, translated: string | null) => void;
}) {
  const { lang, t } = useLanguage();
  const { user } = useAuth();
  const req = { type, id, field };
  const seeded = initialResult && (!initialLang || initialLang === lang) ? initialResult : undefined;
  const [trying, setTrying] = useState(false);
  const [resultEntry, setResultEntry] = useState<{ lang: string; res: ContentResult | undefined }>(() => ({ lang, res: seeded ?? peek(lang, req, text) }));
  const result = resultEntry.lang === lang ? resultEntry.res : (seeded ?? peek(lang, req, text));
  const showOriginal = useShowOriginal(`${type}:${id}`);

  useEffect(() => {
    if (seeded) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setResultEntry({ lang, res: seeded });
      return;
    }
    // English text read in English needs no call at all.
    if (lang === "en" && guessScript(text) === "latin" && looksEnglish(text)) {
      setResultEntry({ lang, res: { text: null, source: "en", status: "same" } });
      return;
    }
    const known = peek(lang, { type, id, field }, text);
    if (known) { setResultEntry({ lang, res: known }); return; }
    setResultEntry({ lang, res: undefined });
    let cancelled = false;
    requestTranslation(lang, { type, id, field }, text).then((r) => { if (!cancelled) setResultEntry({ lang, res: r }); });
    return () => { cancelled = true; };
  }, [lang, type, id, field, text, seeded]);

  const translated = result?.status === "translated" && result.text ? result.text : null;
  // Not translated yet although it may need to be (the AI failed, or translation is paused): offer "Translate".
  // Before Dec 17, 2026 the original just stayed, with no hint and no way to try again.
  // A "same" answer whose shown text is clearly not in the reader's language (e.g. English under Chinese) is suspicious: offer "Translate".
  const suspiciousSame = result?.status === "same" && scriptContradictsLanguage(text, lang);
  const canRetry = Boolean(user) && (result?.status === "error" || result?.status === "paused" || suspiciousSame);
  async function retry(e: React.MouseEvent) {
    stop(e);
    setTrying(true);
    const r = await requestTranslation(lang, { type, id, field }, text, true);
    setTrying(false);
    setResultEntry({ lang, res: r });
  }
  useEffect(() => {
    onTranslated?.(lang, translated);
  }, [onTranslated, lang, translated]);

  // A leading "[LINK](url)" label (also translated "[链接](url)" …) never shows, in the original
  // or in a saved/cached translation (Dec 21, 2026). Previews drop it inside previewText.
  const hideLabel = rich || Boolean(html);
  const full = translated && !showOriginal ? (transform ? transform(translated) : translated) : text;
  const shown = previewWords ? previewText(full, previewWords) : hideLabel ? stripLeadingLinkLabel(full) : full;
  const shownHtml = html && hideLabel ? stripLeadingLinkLabel(html) : html;
  const stop = (e: React.MouseEvent) => { e.stopPropagation(); e.preventDefault(); };

  // When an uncached post is clearly in another script/language (e.g. Chinese opened in English),
  // show a brief translating state with a "Show original" option instead of flashing foreign text.
  const pendingForeign = result === undefined && !showOriginal && Boolean(text.trim()) && scriptContradictsLanguage(text, lang);

  const bodyNode = pendingForeign
    ? (
      <Tag className={className} style={{ opacity: 0.72, ...style }} aria-live="polite">
        <span>{t("translate.translating")}</span>
        {!previewWords && (
          <>
            {" "}
            <button
              type="button"
              className="btn small translate-toggle-btn"
              onClick={(e) => { stop(e); toggleOriginal(`${type}:${id}`); }}
            >
              {t("translate.showOriginal")}
            </button>
          </>
        )}
      </Tag>
    )
    : html && !previewWords && !(translated && !showOriginal)
      ? <RichHtml html={shownHtml!} className={className} style={style} />
      : rich && !previewWords ? <RichText text={shown} className={className} style={style} />
        : previewWords
          ? <Tag className={className} style={{ display: "-webkit-box", WebkitLineClamp: 4, WebkitBoxOrient: "vertical", overflow: "hidden", ...style }}>{shown}</Tag>
          : <Tag className={className} style={style}>{shown}</Tag>;

  return (
    <>
      {wrapBody ? wrapBody(bodyNode) : bodyNode}
      {marker && !note && translated && !showOriginal && (
        <span className="tiny" title={t("translate.machine")} style={{ marginInlineStart: 4 }}>{" "}{t("translate.machineShort")}</span>
      )}
      {note && translated && (
        <div className="tiny translation-notice-2line" style={{ margin: "4px 0 8px" }}>
          <div className="translation-notice-line1">
            <span>{t("translate.from", { language: result?.source ? languageLabel(result.source, lang) : "…" })}</span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              className="btn small translate-toggle-btn"
              onClick={(e) => { stop(e); toggleOriginal(`${type}:${id}`); }}
            >
              {showOriginal ? t("translate.showTranslation") : t("translate.showOriginal")}
            </button>
          </div>
          {!showOriginal && <div className="translation-notice-line2">{t("translate.machine")}</div>}
        </div>
      )}
      {toggle && !note && translated && (
        <div className="tiny translation-notice-2line" style={{ margin: "4px 0 6px" }}>
          <div className="translation-notice-line1">
            <span>{t("translate.from", { language: result?.source ? languageLabel(result.source, lang) : "…" })}</span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              className="btn small translate-toggle-btn"
              onClick={(e) => { stop(e); toggleOriginal(`${type}:${id}`); }}
            >
              {showOriginal ? t("translate.showTranslation") : t("translate.showOriginal")}
            </button>
          </div>
          {!showOriginal && <div className="translation-notice-line2">{t("translate.machine")}</div>}
        </div>
      )}
      {canRetry && (
        <p className="tiny" style={{ margin: "2px 0 8px" }}>
          <button
            type="button"
            onClick={retry}
            disabled={trying}
            style={{ background: "none", border: 0, padding: 0, color: "var(--accent-link)", cursor: "pointer", font: "inherit" }}
          >
            {trying ? t("translate.translating") : t("translate.translate")}
          </button>
          {result?.status === "paused" && <>{" · "}{t("translate.paused")}</>}
          {result?.status === "error" && <>{" · "}{t("translate.failed")}</>}
        </p>
      )}
    </>
  );
}

/**
 * Top-right translation notice for post/file detail headers:
 * "Translated from […] · Show original · Machine translation. It may contain mistakes."
 * Shares the same translation request and Show original state as <Translated>.
 */
export function TranslationNotice({
  type, id, field, text, secondaryField, secondaryText, initialResult, secondaryInitialResult, initialLang,
}: {
  type: "experience-post" | "file" | "comment" | "notice" | "notification" | "appeal" | "key-help";
  id: string;
  field: string;
  text: string;
  secondaryField?: string;
  secondaryText?: string;
  initialResult?: ContentResult;
  secondaryInitialResult?: ContentResult;
  initialLang?: string;
}) {
  const { lang, t } = useLanguage();
  const { user } = useAuth();
  const seeded = initialResult && (!initialLang || initialLang === lang) ? initialResult : undefined;
  const secSeeded = secondaryInitialResult && (!initialLang || initialLang === lang) ? secondaryInitialResult : undefined;
  const [trying, setTrying] = useState(false);
  const [result, setResult] = useState<ContentResult | undefined>(() => seeded ?? peek(lang, { type, id, field }, text));
  const [secResult, setSecResult] = useState<ContentResult | undefined>(() =>
    secSeeded ?? (secondaryField && secondaryText ? peek(lang, { type, id, field: secondaryField }, secondaryText) : undefined)
  );
  const showOriginal = useShowOriginal(`${type}:${id}`);

  useEffect(() => {
    let cancelled = false;
    const runOne = (f: string, txt: string, pre: ContentResult | undefined, setter: (r: ContentResult | undefined) => void) => {
      if (pre) { setter(pre); return; }
      if (!txt.trim()) { setter(undefined); return; }
      if (lang === "en" && guessScript(txt) === "latin" && looksEnglish(txt)) {
        setter({ text: null, source: "en", status: "same" });
        return;
      }
      const known = peek(lang, { type, id, field: f }, txt);
      if (known) { setter(known); return; }
      setter(undefined);
      requestTranslation(lang, { type, id, field: f }, txt).then((r) => { if (!cancelled) setter(r); });
    };
    runOne(field, text, seeded, setResult);
    if (secondaryField && secondaryText) runOne(secondaryField, secondaryText, secSeeded, setSecResult);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    else setSecResult(undefined);
    return () => { cancelled = true; };
  }, [lang, type, id, field, text, secondaryField, secondaryText, seeded, secSeeded]);

  const active = (result?.status === "translated" && result.text)
    ? result
    : (secResult?.status === "translated" && secResult.text)
      ? secResult
      : result ?? secResult;
  const translated = active?.status === "translated" && active.text ? active.text : null;
  const suspiciousSame =
    (result?.status === "same" && scriptContradictsLanguage(text, lang)) ||
    Boolean(secResult?.status === "same" && secondaryText && scriptContradictsLanguage(secondaryText, lang));
  const canRetry = Boolean(user) && !translated && (active?.status === "error" || active?.status === "paused" || suspiciousSame);
  const stop = (e: React.MouseEvent) => { e.stopPropagation(); e.preventDefault(); };

  async function retry(e: React.MouseEvent) {
    stop(e);
    setTrying(true);
    const [r1, r2] = await Promise.all([
      text.trim() ? requestTranslation(lang, { type, id, field }, text, true) : Promise.resolve(undefined),
      secondaryField && secondaryText?.trim() ? requestTranslation(lang, { type, id, field: secondaryField }, secondaryText, true) : Promise.resolve(undefined),
    ]);
    setTrying(false);
    if (r1) setResult(r1);
    if (r2) setSecResult(r2);
  }

  if (translated) {
    return (
      <div className="tiny translation-notice-top translation-notice-2line">
        <div className="translation-notice-line1">
          <span>{t("translate.from", { language: active?.source ? languageLabel(active.source, lang) : "…" })}</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            className="btn small translate-toggle-btn"
            onClick={(e) => { stop(e); toggleOriginal(`${type}:${id}`); }}
          >
            {showOriginal ? t("translate.showTranslation") : t("translate.showOriginal")}
          </button>
        </div>
        {!showOriginal && <div className="translation-notice-line2">{t("translate.machine")}</div>}
      </div>
    );
  }

  if (canRetry) {
    return (
      <span className="tiny translation-notice-top">
        <button
          type="button"
          onClick={retry}
          disabled={trying}
          style={{ background: "none", border: 0, padding: 0, color: "var(--accent-link)", cursor: "pointer", font: "inherit" }}
        >
          {trying ? t("translate.translating") : t("translate.translate")}
        </button>
        {result?.status === "paused" && <>{" · "}{t("translate.paused")}</>}
        {result?.status === "error" && <>{" · "}{t("translate.failed")}</>}
      </span>
    );
  }

  return null;
}