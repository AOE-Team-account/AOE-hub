"use client";

import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { RichText } from "@/components/ui/RichText";

/** File names this can preview (the server checks again). */
export function canPreview(label: string, mime: string): boolean {
  return mime === "text/plain" || mime === "text/markdown" || mime === "application/pdf"
    || mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    || /\.(txt|md|docx|pdf)$/i.test(label);
}

// "Preview" under a .txt, .docx or .pdf file: shows the words with their simple
// formatting, drawn by the page itself (never the file's own code), so a file
// cannot run anything in the reader's browser.
export function FilePreview({ assetId }: { assetId: string }) {
  const { t } = useLanguage();
  const { requireAuth } = useAuth();
  const [state, setState] = useState<{ kind: string; text: string } | "loading" | "error" | null>(null);

  async function load() {
    if (!requireAuth()) return;
    if (state && state !== "error") return setState(null);
    setState("loading");
    const res = await fetch(`/api/preview/${assetId}`).catch(() => null);
    const d = res?.ok ? ((await res.json().catch(() => null)) as { kind: string; text: string } | null) : null;
    setState(d ? d : "error");
  }

  return (
    <div style={{ marginTop: 6 }}>
      <button type="button" className="btn small" onClick={load} aria-expanded={!!state && state !== "error" && state !== "loading"}>
        {state && state !== "error" && state !== "loading" ? t("preview.hide") : t("preview.show")}
      </button>
      {state === "loading" && <p className="tiny">{t("common.loading")}</p>}
      {state === "error" && <p className="tiny" style={{ color: "#b5471f" }}>{t("preview.failed")}</p>}
      {state && typeof state === "object" && (
        <div className="card" style={{ marginTop: 8, maxHeight: 480, overflow: "auto", background: "var(--bg)" }}>
          {!state.text.trim() ? <p className="tiny">{t("preview.empty")}</p>
            : state.kind === "txt" ? <p className="muted" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{state.text}</p>
            : <RichText text={state.text} className="muted" />}
          <p className="tiny" style={{ marginTop: 8 }}>{t("preview.note")}</p>
        </div>
      )}
    </div>
  );
}
