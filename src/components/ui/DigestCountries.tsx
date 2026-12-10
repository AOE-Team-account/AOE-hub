"use client";

import { useMemo } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { DIGEST_COUNTRIES, DIGEST_COUNTRIES_MAX } from "@/lib/digest/config";

// Multi-select of the countries a member wants news, new laws and regulations from in the weekly email.
// Its own pick for this email only (never the IP address). Used on first sign-in (onboarding) and in Settings.
export function DigestCountries(p: { value: string[]; onChange: (v: string[]) => void }) {
  const { t, lang } = useLanguage();
  const names = useMemo(() => {
    let dn: Intl.DisplayNames | null = null;
    try { dn = new Intl.DisplayNames([lang], { type: "region" }); } catch { /* keep the English names */ }
    return DIGEST_COUNTRIES.map((c) => ({ code: c.code, name: dn?.of(c.code) ?? c.name })).sort((a, b) => a.name.localeCompare(b.name, lang));
  }, [lang]);
  const toggle = (code: string) => {
    if (p.value.includes(code)) p.onChange(p.value.filter((c) => c !== code));
    else if (p.value.length < DIGEST_COUNTRIES_MAX) p.onChange([...p.value, code]);
  };
  return (
    <fieldset style={{ border: 0, padding: 0, margin: "14px 0 0" }}>
      <legend className="field-label" style={{ padding: 0 }}>{t("digest.countries.question")}</legend>
      <div className="row wrap" style={{ gap: "6px 14px" }}>
        {names.map((c) => (
          <label key={c.code} className="row" style={{ gap: 6, cursor: "pointer" }}>
            <input type="checkbox" checked={p.value.includes(c.code)} onChange={() => toggle(c.code)} style={{ width: "auto" }} />
            <span className="tiny">{c.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
