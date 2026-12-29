"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { requestTranslation, peek, toggleOriginal, useShowOriginal, type ContentResult } from "@/lib/i18n/content-client";
import { pinnedParts, pinnedTranslatedParts, previewText } from "@/lib/text/preview";

type Kind = "experience-post" | "file";
const isTr = (r?: ContentResult) => (r?.status === "translated" && r.text ? r.text : null);

/**
 * One pinned item's bold title line and short preview (Dec 18, 2026). Both lines are drawn from the
 * same pair of translations, so a machine-translated item is split the same way as the original and
 * never shows the same words twice. The small "Show original" switch sits under the title line.
 */
export function PinnedLines({ type, id, title, body, isFile }: { type: Kind; id: string; title: string; body: string; isFile: boolean }) {
  const { t, lang } = useLanguage();
  const parts = pinnedParts(title, body);
  const bodyField = isFile ? "description" : "body";
  const titleField = parts.titleFromBody ? bodyField : "title";
  const titleSrc = parts.titleFromBody ? body : title;
  const [rt, setRt] = useState<ContentResult | undefined>(() => peek(lang, { type, id, field: titleField }, titleSrc));
  const [rb, setRb] = useState<ContentResult | undefined>(() => peek(lang, { type, id, field: bodyField }, body));
  const showOriginal = useShowOriginal(type + ":" + id);

  useEffect(() => {
    let cancelled = false;
    requestTranslation(lang, { type, id, field: titleField }, titleSrc).then((r) => { if (!cancelled) setRt(r); });
    if (!isFile) requestTranslation(lang, { type, id, field: bodyField }, body).then((r) => { if (!cancelled) setRb(r); });
    return () => { cancelled = true; };
  }, [lang, type, id, titleField, bodyField, titleSrc, body, isFile]);

  const tt = isTr(rt);
  const tb = isFile ? tt : isTr(rb);
  const translated = Boolean(tt || tb);
  const shown = translated && !showOriginal
    ? pinnedTranslatedParts(title, body, parts.titleFromBody ? { title: null, body: tt ?? tb } : { title: tt, body: tb })
    : { title: parts.title, preview: parts.preview };
  const stop = (e: React.MouseEvent) => { e.stopPropagation(); e.preventDefault(); };
  const clamp = { display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" } as React.CSSProperties;

  return (
    <>
      {shown.title && (
        <span className="pinned-title" style={{ ...clamp, fontWeight: 700 }}>
          {previewText(shown.title, 25)}
          {translated && !showOriginal && <span className="tiny" title={t("translate.machine")} style={{ marginInlineStart: 4, fontWeight: 400 }}>{" "}{t("translate.machineShort")}</span>}
        </span>
      )}
      {shown.preview && (
        <p className={shown.title ? "muted pinned-body" : "pinned-title"} style={{ ...clamp, fontWeight: 400, fontSize: 14, margin: "2px 0 0" }}>
          {previewText(shown.preview, 25)}
        </p>
      )}
      {translated && (
        <p className="tiny" style={{ margin: "2px 0 4px" }}>
          <button type="button" onClick={(e) => { stop(e); toggleOriginal(type + ":" + id); }} style={{ background: "none", border: 0, padding: 0, color: "var(--accent-link)", cursor: "pointer", font: "inherit" }}>
            {showOriginal ? t("translate.showTranslation") : t("translate.showOriginal")}
          </button>
          {!showOriginal && <>{" · "}{t("translate.machine")}</>}
        </p>
      )}
    </>
  );
}
