"use client";

import { useLanguage } from "@/contexts/LanguageContext";

// Use the client language so these labels change in the same render as the rest of the page,
// without waiting for the server to refresh.
export function PinnedTitleLabel() {
  const { t } = useLanguage();
  return <>{t("pins.title")}</>;
}

export function PinnedByLabel({ name }: { name?: string }) {
  const { t } = useLanguage();
  return <>{t("verified.by", { name: name ?? t("verified.aMember") })}</>;
}
