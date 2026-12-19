"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";

/** Formats an ISO timestamp in the visitor's browser local timezone (avoids server UTC date). */
export function LocalDate({ iso, options }: { iso: string; options?: Intl.DateTimeFormatOptions }) {
  const { lang } = useLanguage();
  const [text, setText] = useState<string>("");

  useEffect(() => {
    try {
      setText(new Date(iso).toLocaleDateString(lang, options));
    } catch {
      setText(new Date(iso).toLocaleDateString());
    }
  }, [iso, lang, options]);

  return <time dateTime={iso} suppressHydrationWarning>{text}</time>;
}
