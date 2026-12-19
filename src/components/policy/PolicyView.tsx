"use client";

import { useState, type ReactNode } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { languageLabel } from "@/lib/translate/languages";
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
}

// One policy page. English and Chinese are official; Traditional Chinese uses
// a written zh-TW file when one exists, otherwise it is converted automatically (characters only);
// any other language sees English first, with a button that machine-translates it (works even
// before sign-in) using the same 2-line translation notice and visible Show original button.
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

  const unofficial = translated && !showOfficial;
  const shown = unofficial ? translated : { title: doc.title, text: doc.body };

  return (
    <>
    <BackLink label={t("common.back")} />
    {top}
    <article className="card" aria-label={hideTitle ? shown.title : undefined}>
      {!hideTitle && <h1 style={{ fontSize: 22, margin: "0 0 4px" }}>{shown.title}</h1>}
      <p className="tiny" style={{ marginBottom: 12 }}>{t(doc.draft ? "policy.version" : "policy.versionEffective", { version: doc.version, date: doc.updated })}</p>

      {doc.draft && <p className="policy-note"><strong>{t("policy.draft")}</strong></p>}
      {doc.converted && <p className="tiny" style={{ marginBottom: 10 }}>{t("policy.converted")}</p>}
      {doc.needsTranslation && !translated && <p className="tiny" style={{ marginBottom: 10 }}>{t("policy.englishOfficial")}</p>}
      {unofficial && <p className="policy-note"><strong>{t("policy.unofficial")}</strong></p>}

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
                <span>{t("translate.from", { language: languageLabel("en", lang) })}</span>
                <span aria-hidden="true">·</span>
                <button type="button" className="btn small translate-toggle-btn" onClick={() => setShowOfficial((v) => !v)}>
                  {showOfficial ? t("translate.showTranslation") : t("translate.showOriginal")}
                </button>
              </div>
              {!showOfficial && <div className="translation-notice-line2">{t("translate.machine")}</div>}
            </div>
          )}
          {state === "paused" && <p className="tiny" style={{ marginTop: 6 }}>{t("policy.paused")}</p>}
          {state === "error" && <p className="tiny" style={{ marginTop: 6 }}>{t("policy.error")}</p>}
        </div>
      )}

      <Markdown text={shown.text} />
    </article>
    </>
  );
}
