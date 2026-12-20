"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { takeBlockedUnknownReason } from "@/lib/geo/blocked-reason";
import { CONTACT_EMAIL } from "@/lib/site";
import { SafeEmailLink } from "@/components/ui/SafeEmailLink";

const linkStyle = {
  color: "var(--accent-link)",
  display: "inline-flex",
  alignItems: "center",
  minHeight: 24,
} as const;

const emptySubscribe = () => () => {};

// Cached so React can call getSnapshot more than once, and so clearing storage
// cannot flip the page to the other wording. Reset when the page unmounts.
let variantCache: "country" | "unknown" | null = null;

function getVariantSnapshot(): "country" | "unknown" {
  if (variantCache === null) {
    variantCache = takeBlockedUnknownReason() ? "unknown" : "country";
  }
  return variantCache;
}

function getServerVariantSnapshot(): "pending" {
  return "pending";
}

// Shown when the region check refuses a sign-up. Nothing about the visitor
// (address, country, reason) is passed in the URL or shown here.
// "country": the address appears to be in a blocked region (Leo's sign-up-only text).
// "unknown": the site could not tell, so lines 2 and 3 are hidden and the title
// is replaced. On a server render the wording is not shown yet, so the wrong
// text does not flash.
export default function BlockedPage() {
  const { t } = useLanguage();
  const variant = useSyncExternalStore(emptySubscribe, getVariantSnapshot, getServerVariantSnapshot);

  useEffect(() => {
    return () => {
      variantCache = null;
    };
  }, []);

  if (variant === "pending") return null;

  return (
    <>
      <p role="heading" aria-level={1} className="title" style={{ marginBottom: 8 }}>
        {t(variant === "unknown" ? "blocked.unavailable" : "blocked.title")}
      </p>
      {variant === "country" ? (
        <>
          <p className="muted">{t("blocked.line")}</p>
          <p className="muted" style={{ marginTop: 14 }}>{t("blocked.law")}</p>
        </>
      ) : null}
      <p className="muted" style={{ marginTop: 14 }}>
        {t("blocked.browse")}{" "}
        <a href="/" style={linkStyle}>{t("blocked.browseLink")}</a>
      </p>
      {CONTACT_EMAIL ? (
        <p className="muted" style={{ marginTop: 40, fontSize: "0.85em" }}>
          <SafeEmailLink user={CONTACT_EMAIL.split("@")[0]} domain={CONTACT_EMAIL.split("@")[1] ?? ""} style={linkStyle}>{t("blocked.mistake", { email: CONTACT_EMAIL.replace("@", " [at] ") })}</SafeEmailLink>
        </p>
      ) : null}
    </>
  );
}
