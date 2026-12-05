"use client";

import Link from "next/link";
import { useLanguage } from "@/contexts/LanguageContext";
import { CONTACT_EMAIL } from "@/lib/site";

const linkStyle = {
  color: "var(--accent-link)",
  display: "inline-flex",
  alignItems: "center",
  minHeight: 24,
} as const;

// Shown when the region check refuses a sign-up. Nothing about the visitor
// (address, country, reason) is passed in the URL or shown here. The words are
// placeholders until the law advisor's final text is dropped into the three
// language files (keys blocked.*).
export default function BlockedPage() {
  const { t } = useLanguage();
  return (
    <>
      <p role="heading" aria-level={1} className="title" style={{ marginBottom: 8 }}>{t("blocked.title")}</p>
      <p className="muted">{t("blocked.line")}</p>
      <p className="muted" style={{ marginTop: 14 }}>{t("blocked.law")}</p>
      <p className="muted" style={{ marginTop: 14 }}>
        {t("blocked.browse")}{" "}
        <Link href="/" style={linkStyle}>{t("blocked.browseLink")}</Link>
      </p>
      {CONTACT_EMAIL ? (
        <p className="muted" style={{ marginTop: 40, fontSize: "0.85em" }}>
          <a href={`mailto:${CONTACT_EMAIL}`} style={linkStyle}>{t("blocked.mistake", { email: CONTACT_EMAIL })}</a>
        </p>
      ) : null}
    </>
  );
}
