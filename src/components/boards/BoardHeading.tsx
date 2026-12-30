"use client";

import { useLanguage } from "@/contexts/LanguageContext";
import type { UiKey } from "@/lib/i18n/strings";

/** Board page heading that stays in sync when the member switches language in the header. */
export function BoardHeading({ labelKey }: { labelKey: UiKey; initialText?: string }) {
  const { t } = useLanguage();
  return <h1 className="board-title">{t(labelKey)}</h1>;
}
