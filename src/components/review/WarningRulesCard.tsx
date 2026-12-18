"use client";

import { useLanguage } from "@/contexts/LanguageContext";

// Clearly writes out the green/yellow/red warning meanings and automatic rollover
// rules inside the Watcher, Deacon, and Creator panels (kept in sync with
// private.warning_counts, warn_user, and report_to_creator in supabase/schema.sql).
export function WarningRulesCard() {
  const { t } = useLanguage();
  return (
    <div className="card warning-rules-card" style={{ marginBottom: 12 }}>
      <p role="heading" aria-level={3} style={{ fontWeight: 600, margin: "0 0 6px", fontSize: 14 }}>
        {t("staff.warningRules.title")}
      </p>
      <p className="tiny" style={{ margin: "0 0 8px" }}>
        {t("staff.warningRules.intro")}
      </p>
      <ul className="tiny" style={{ margin: "0 0 8px", paddingInlineStart: 18, lineHeight: 1.55 }}>
        <li><strong style={{ color: "#2e7d32" }}>{t("staff.warningRules.green")}</strong></li>
        <li><strong style={{ color: "#b26a00" }}>{t("staff.warningRules.yellow")}</strong></li>
        <li><strong style={{ color: "#c62828" }}>{t("staff.warningRules.red")}</strong></li>
      </ul>
      <p className="tiny" style={{ fontWeight: 600, margin: "0 0 4px" }}>
        {t("staff.warningRules.rolloverTitle")}
      </p>
      <ul className="tiny" style={{ margin: 0, paddingInlineStart: 18, lineHeight: 1.55 }}>
        <li>{t("staff.warningRules.r1")}</li>
        <li>{t("staff.warningRules.r2")}</li>
        <li>{t("staff.warningRules.r3")}</li>
        <li>{t("staff.warningRules.r4")}</li>
      </ul>
    </div>
  );
}
