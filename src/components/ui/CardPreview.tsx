"use client";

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
  const titleSeed = useBoardTranslation(type, id, parts.titleFromBody ? bodyField : "title");
  const bodySeed = useBoardTranslation(type, id, bodyField);
  const titleField = parts.titleFromBody ? bodyField : "title";
  // A preview that only repeats the title adds nothing, so it is hidden.
  const norm = (v: string) => stripMarks(v).toLowerCase().replace(/[\s…]+$/g, "").trim();
  const repeatsTitle = Boolean(parts.title) && Boolean(norm(parts.preview)) && norm(parts.preview) === norm(parts.title);
  return (
    <>
      {parts.title ? (
        <Translated type={type} id={id} field={titleField} text={parts.title} as={titleAs} marker={marker} toggle={toggle} previewWords={titleWords ?? words} initialResult={titleSeed.result} initialLang={titleSeed.lang} transform={parts.titleFromBody ? translatedCardTitle : undefined} className={titleClass} style={{ margin: "0 0 4px", ...titleStyle }} />
      ) : reserve ? (
        <p className={titleClass + " card-title-empty"} aria-hidden="true" style={{ margin: "0 0 4px", ...titleStyle }} />
      ) : null}
      {repeatsTitle ? (
        reserve ? <p className={bodyClass} aria-hidden="true" style={bodyStyle}>&nbsp;</p> : null
      ) : (
        <Translated type={type} id={id} field={bodyField} text={parts.preview || " "} className={bodyClass} previewWords={words} style={bodyStyle} initialResult={bodySeed.result} initialLang={bodySeed.lang} transform={(tr) => translatedCardBody(tr, parts.titleFromBody, parts.title)} />
      )}
    </>
  );
}
