"use client";

import { useState, type ReactNode } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { LANGUAGE_NAMES } from "@/lib/i18n/strings";
import { Markdown } from "./Markdown";
import { BackLink } from "@/components/ui/BackLink";

export interface PolicyViewDoc {
  slug: string;
  title: string;
  version: string;
  updated: string;
  draft: boolean;
  body: string;
  written: "en" | "zh-CN" | "zh-TW";
  converted: boolean;
  needsTranslation: boolean;
  original?: { title: string; body: string };
}

// One policy page. When viewing a non-English policy (either a pre-translated Chinese
// edition with an English original, or a machine-translated edition in another language),
// always show the 2-line translation notice + visible "Show original" button (works both
// before sign-in and after sign-in).
export function PolicyView({ doc, hideTitle, top }: { doc: PolicyViewDoc; hideTitle?: boolean; top?: ReactNode }) {
  const { t, lang } = useLanguage();
  const [state, setState] = useState<"idle" | "busy" | "paused" | "error" | "done">("idle");
  const [translated, setTranslated] = useState<{ title: string; text: string } | null>(null);
  const [showOfficial, setShowOfficial] = useState(false);

  async function translate() {
    setState("busy");
    try {
      const res = await fetch("/api/policy-translate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: doc.slug, lang }) });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.status === "ok") { setTranslated({ title: d.title, text: d.text }); setState("done"); setShowOfficial(false); return; }
      setState(res.status === 429 || d.status === "paused" ? "paused" : "error");
    } catch {
      setState("error");
    }
  }

  const hasBuiltInNonEnglish = doc.written !== "en" && Boolean(doc.original);
  const unofficial = Boolean(translated && !showOfficial);
  const showingOriginalEnglish = hasBuiltInNonEnglish && showOfficial && doc.original;
  const shown = unofficial && translated
    ? translated
    : showingOriginalEnglish
      ? { title: showingOriginalEnglish.title, text: showingOriginalEnglish.body }
      : { title: doc.title, text: doc.body };

  return (
    <>
    <BackLink label={t("common.back")} />
    {top}
    <article className="card" aria-label={hideTitle ? shown.title : undefined}>
      {!hideTitle && <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>{shown.title}</h1>}
      <p className="tiny" style={{ marginBottom: 12 }}>{t(doc.draft ? "policy.version" : "policy.versionEffective", { version: doc.version, date: doc.updated })}</p>

      {doc.draft && <p className="policy-note"><strong>{t("policy.draft")}</strong></p>}
      {doc.converted && !showOfficial && <p className="tiny" style={{ marginBottom: 10 }}>{t("policy.converted")}</p>}
      {doc.needsTranslation && !translated && <p className="tiny" style={{ marginBottom: 10 }}>{t("policy.englishOfficial")}</p>}
      {unofficial && <p className="policy-note"><strong>{t("policy.unofficial")}</strong></p>}

      {hasBuiltInNonEnglish && (
        <div style={{ marginBottom: 14 }}>
          <div className="tiny translation-notice-2line">
            <div className="translation-notice-line1">
              <span>{t("translate.from", { language: LANGUAGE_NAMES.en })}</span>
              <span aria-hidden="true">·</span>
              <button type="button" className="btn small translate-toggle-btn" onClick={() => setShowOfficial((v) => !v)}>
                {showOfficial ? t("translate.showTranslation") : t("translate.showOriginal")}
              </button>
            </div>
            {!showOfficial && <div className="translation-notice-line2">{t("translate.machine")}</div>}
          </div>
        </div>
      )}

      {doc.needsTranslation && (
        <div style={{ marginBottom: 14 }}>
          {!translated && (
            <button type="button" className="btn small translate-toggle-btn" onClick={translate} disabled={state === "busy"}>
              {state === "busy" ? t("policy.translating") : t("policy.translate")}
            </button>
          )}
          {translated && (
            <div className="tiny translation-notice-2line">
              <div className="translation-notice-line1">
                <span>{t("translate.from", { language: LANGUAGE_NAMES.en })}</span>
                <span aria-hidden="true">·</span>
                <button type="button" className="btn small translate-toggle-btn" onClick={() => setShowOfficial((v) => !v)}>
                  {showOfficial ? t("translate.showTranslation") : t("translate.showOriginal")}
                </button>
              </div>
              {!showOfficial && <div className="translation-notice-line2">{t("translate.machine")}</div>}
            </div>
          )}
          {state === "paused" && <p className="tiny" style={{ marginTop: 6 }}>{t("policy.paused")}</p>}
          {state === "error" && <p className="tiny" style={{ marginTop: 6 }}>{t("policy.failed")}</p>}
        </div>
      )}

      <Markdown text={shown.text} />
    </article>
    </>
  );
}
