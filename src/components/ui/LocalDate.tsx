"use client";

import { useSyncExternalStore } from "react";
import { useLanguage } from "@/contexts/LanguageContext";

const subscribe = () => () => {};

/** Formats an ISO timestamp in the visitor's browser local timezone (avoids server UTC date). */
export function LocalDate({ iso, options }: { iso: string; options?: Intl.DateTimeFormatOptions }) {
  const { lang } = useLanguage();
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);
  let text = "";
  if (mounted) {
    try {
      text = new Date(iso).toLocaleDateString(lang, options);
    } catch {
      text = new Date(iso).toLocaleDateString();
    }
  }
  return <time dateTime={iso} suppressHydrationWarning>{text}</time>;
}
