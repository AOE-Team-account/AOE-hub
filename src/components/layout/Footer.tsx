"use client";

import Link from "next/link";
import { useLanguage } from "@/contexts/LanguageContext";
import { POLICY_NAME_KEYS, POLICY_SLUGS } from "@/lib/policies/slugs";

export function Footer() {
  const { t, machineTranslated } = useLanguage();
  return (
    <footer className="site-footer">
      <nav aria-label={t("footer.label")}>
        {POLICY_SLUGS.map((slug) => (
          <Link key={slug} href={`/policy/${slug}`}>{t(POLICY_NAME_KEYS[slug])}</Link>
        ))}
        <Link href="/support">{t("footer.donate")}</Link>
      </nav>
      {machineTranslated && <p style={{ margin: "6px 0 0" }}>{t("lang.aiMark")} {t("common.machineTranslated")}</p>}
      <p style={{ margin: "6px 0 0" }}>{t("footer.line")}</p>
      <p style={{ margin: "6px 0 0" }}>
        <a href="https://db-ip.com">{t("footer.geoCredit")}</a> ·{" "}
        <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">{t("footer.weatherCredit")}</a>{" "}(<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>)
      </p>
    </footer>
  );
}
