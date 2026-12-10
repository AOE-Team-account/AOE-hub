"use client";

import { useLanguage } from "@/contexts/LanguageContext";

// The weekly best-posts email box for the sign-up form and the policy-update page. The starting
// state comes from DIGEST_OPT_IN_DEFAULT (src/lib/digest/config.ts): the parent page uses it for its
// useState. The country is its own pick for this email only (never the IP address) and is optional.
export function DigestOptIn(p: { checked: boolean; onChecked: (v: boolean) => void; parentOffAt?: string | null }) {
  const { t, lang } = useLanguage();
  const parentOffDate = p.parentOffAt ? (() => { try { return new Date(p.parentOffAt as string).toLocaleDateString(lang, { year: "numeric", month: "long", day: "numeric" }); } catch { return p.parentOffAt; } })() : null;
  return (
    <div style={{ marginTop: 14 }}>
      <label className="row" style={{ gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
        <input type="checkbox" checked={p.checked} onChange={(e) => p.onChecked(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
        <span className="tiny">{t("digest.optIn")}</span>
      </label>
      {parentOffDate && <p className="tiny" style={{ margin: "6px 0 0" }}>{t("digest.settings.offByLink", { date: parentOffDate })}</p>}
      <p className="tiny" style={{ margin: "6px 0 0" }}>{t("digest.optInParent")}</p>
    </div>
  );
}
