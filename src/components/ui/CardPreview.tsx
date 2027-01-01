"use client";

import { useCallback, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { peek } from "@/lib/i18n/content-client";
import { Translated } from "@/components/ui/Translated";
import { useBoardTranslation } from "@/components/ui/BoardTranslations";
import { cardParts, stripMarks, translatedCardBody, translatedCardTitle } from "@/lib/text/preview";

// The title line and the clamped preview of a board, profile or pinned card (Dec 17, 2026).
// Title: the post's own title, or if it has none, the body's first heading. The heading is
// dropped from the preview so it is not repeated. With no title and no heading, only the
// preview shows; an empty title line keeps its space so all cards stay the same height.
export function CardPreview({
  type, id, title, body, words = 40, titleWords, titleClass = "title card-title", bodyClass = "muted card-body",
  titleStyle, bodyStyle, titleAs, marker = false, toggle = false, bodyField = "body", reserve = true,
}: {
  type: "experience-post" | "file";
  id: string;
  title?: string | null;
  body: string;
  words?: number;
  titleWords?: number;
  titleClass?: string;
  bodyClass?: string;
  titleStyle?: React.CSSProperties;
  bodyStyle?: React.CSSProperties;
  titleAs?: "p" | "span" | "div";
  marker?: boolean;
  toggle?: boolean;
  bodyField?: string;
  /** Keep an empty title line so cards without a title stay the same height. */
  reserve?: boolean;
}) {
  const parts = cardParts(title, body);
  const { lang } = useLanguage();
  const titleKey = type + ":" + id + ":" + lang + ":" + parts.title;
  const [receivedTitle, setReceivedTitle] = useState<{ key: string; text: string | null } | null>(null);
  const onTranslatedTitle = useCallback((language: string, text: string | null) => {
    const key = type + ":" + id + ":" + language + ":" + parts.title;
    setReceivedTitle((old) => old?.key === key && old.text === text ? old : { key, text });
  }, [type, id, parts.title]);
  const titleSeed = useBoardTranslation(type, id, parts.titleFromBody ? bodyField : "title");
  const bodySeed = useBoardTranslation(type, id, bodyField);
  const titleField = parts.titleFromBody ? bodyField : "title";
  const titleResult = titleSeed.result && (!titleSeed.lang || titleSeed.lang === lang)
    ? titleSeed.result
    : (!parts.titleFromBody && parts.title ? peek(lang, { type, id, field: "title" }, parts.title) : undefined);
  const translatedTitle = receivedTitle?.key === titleKey
    ? receivedTitle.text
    : titleResult?.status === "translated" ? titleResult.text : null;
  // A preview that only repeats the title adds nothing, so it is hidden.
  const norm = (v: string) => stripMarks(v).toLowerCase().replace(/[\s…]+$/g, "").trim();
  const repeatsTitle = Boolean(parts.title) && Boolean(norm(parts.preview)) && norm(parts.preview) === norm(parts.title);
  return (
    <>
      {parts.title ? (
        <Translated type={type} id={id} field={titleField} text={parts.title} as={titleAs} marker={marker} toggle={toggle} previewWords={titleWords ?? words} initialResult={titleSeed.result} initialLang={titleSeed.lang} transform={parts.titleFromBody ? translatedCardTitle : undefined} onTranslated={parts.titleFromBody ? undefined : onTranslatedTitle} className={titleClass} style={{ margin: "0 0 4px", ...titleStyle }} />
      ) : reserve ? (
        <p className={titleClass + " card-title-empty"} aria-hidden="true" style={{ margin: "0 0 4px", ...titleStyle }} />
      ) : null}
      {repeatsTitle ? (
        reserve ? <p className={bodyClass} aria-hidden="true" style={bodyStyle}>&nbsp;</p> : null
      ) : (
        <Translated type={type} id={id} field={bodyField} text={parts.preview || " "} className={bodyClass} previewWords={words} style={bodyStyle} initialResult={bodySeed.result} initialLang={bodySeed.lang} transform={(tr) => translatedCardBody(tr, parts.titleFromBody, parts.title, translatedTitle)} />
      )}
    </>
  );
}
