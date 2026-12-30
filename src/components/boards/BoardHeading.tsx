"use client";

import { useLanguage } from "@/contexts/LanguageContext";
import type { UiKey } from "@/lib/i18n/strings";

/** Board page heading that stays in sync when the member switches language in the header. */
export function BoardHeading({ labelKey, initialText }: { labelKey: UiKey; initialText: string }) {
  const { t, ready } = useLanguage();
  return <h1 className="board-title">{ready ? t(labelKey) : initialText}</h1>;
}
