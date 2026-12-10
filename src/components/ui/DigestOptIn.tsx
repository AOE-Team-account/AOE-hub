"use client";

import { useMemo } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { DIGEST_COUNTRIES } from "@/lib/digest/config";

// The weekly best-posts email box for the sign-up form and the policy-update page. The starting
// state comes from DIGEST_OPT_IN_DEFAULT (src/lib/digest/config.ts): the parent page uses it for its
// useState. The country is its own pick for this email only (never the IP address) and is optional.
export function DigestOptIn(p: { checked: boolean; onChecked: (v: boolean) => void; country: string; onCountry: (v: string) => void }) {
  const { t, lang } = useLanguage();
  const names = useMemo(() => {
    let dn: Intl.DisplayNames | null = null;
    try { dn = new Intl.DisplayNames([lang], { type: "region" }); } catch { /* keep the English names */ }
    return DIGEST_COUNTRIES.map((c) => ({ code: c.code, name: dn?.of(c.code) ?? c.name })).sort((a, b) => a.name.localeCompare(b.name, lang));
  }, [lang]);
  return (
    <div style={{ marginTop: 14 }}>
      <label className="row" style={{ gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
        <input type="checkbox" checked={p.checked} onChange={(e) => p.onChecked(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
        <span className="tiny">{t("digest.optIn")}</span>
      </label>
      {p.checked && (
        <>
          <label className="field-label" htmlFor="digest-country">{t("digest.country.label")}</label>
          <select id="digest-country" value={p.country} onChange={(e) => p.onCountry(e.target.value)}>
            <option value="">{t("digest.country.none")}</option>
            {names.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </>
      )}
      <p className="tiny" style={{ margin: "6px 0 0" }}>{t("digest.optInParent")}</p>
    </div>
  );
}
