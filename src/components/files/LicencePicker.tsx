"use client";

import { useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { LICENCES, LICENCE_HELP_KEY, LICENCE_KEY, type Licence } from "@/lib/files/licences";

// Licence choice for an upload (or when the owner edits a file). Each option has a "?" that shows a short
// explanation. The default is CC BY-NC 4.0.
export function LicencePicker({ value, onChange, idPrefix = "licence", linkOnly = false }: { value: Licence; onChange: (v: Licence) => void; idPrefix?: string; linkOnly?: boolean }) {
  const { t } = useLanguage();
  const [openHelp, setOpenHelp] = useState<Licence | null>(null);
  return (
    <fieldset style={{ border: 0, padding: 0, margin: "14px 0 0" }}>
      <legend className="field-label" style={{ padding: 0 }}>{t(linkOnly ? "upload.licenceLabelLink" : "upload.licenceLabel")}</legend>
      {LICENCES.map((l) => (
        <div key={l} style={{ marginBottom: 6 }}>
          <div className="row" style={{ gap: 6, alignItems: "center" }}>
            <label className="check-item" style={{ margin: 0 }}>
              <input type="radio" name={idPrefix} checked={value === l} onChange={() => onChange(l)} style={{ width: "auto" }} />
              <span>{t(LICENCE_KEY[l])}</span>
            </label>
            <button
              type="button"
              aria-label={t("upload.licenceHelp")}
              aria-expanded={openHelp === l}
              title={t(LICENCE_HELP_KEY[l])}
              onClick={() => setOpenHelp((h) => (h === l ? null : l))}
              style={{ width: 20, height: 20, borderRadius: "50%", border: "1px solid var(--border, #bbb)", background: "none", cursor: "pointer", fontSize: 12, lineHeight: "18px", padding: 0 }}
            >
              ?
            </button>
          </div>
          {openHelp === l && <p className="tiny" role="note" style={{ margin: "2px 0 4px 24px" }}>{t(LICENCE_HELP_KEY[l])}</p>}
        </div>
      ))}
    </fieldset>
  );
}
