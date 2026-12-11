"use client";

import { useLanguage } from "@/contexts/LanguageContext";
import type { UiKey } from "@/lib/i18n/strings";

// The weekly best-posts email box. On first sign-in (onboarding) and on /policies-update it sits right after
// the country picker and uses the label digest.optInLabel; Settings keeps its own label (digest.optIn).
// The starting state comes from DIGEST_OPT_IN_DEFAULT (src/lib/digest/config.ts, false: unticked opt-in):
// the parent page uses it for its useState. The country is its own pick for this email only (never the IP
// address) and is optional.
export function DigestOptIn(p: { checked: boolean; onChecked: (v: boolean) => void; parentOffAt?: string | null; labelKey?: UiKey }) {
  const { t, lang } = useLanguage();
  const parentOffDate = p.parentOffAt ? (() => { try { return new Date(p.parentOffAt as string).toLocaleDateString(lang, { year: "numeric", month: "long", day: "numeric" }); } catch { return p.parentOffAt; } })() : null;
  return (
    <div style={{ marginTop: 14 }}>
      <label className="row" style={{ gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
        <input type="checkbox" checked={p.checked} onChange={(e) => p.onChecked(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
        <span className="tiny">{t(p.labelKey ?? "digest.optIn")}</span>
      </label>
      {parentOffDate && <p className="tiny" style={{ margin: "6px 0 0" }}>{t("digest.settings.offByLink", { date: parentOffDate })}</p>}
      <p className="tiny" style={{ margin: "6px 0 0" }}>{t("digest.optInParent")}</p>
    </div>
  );
}
