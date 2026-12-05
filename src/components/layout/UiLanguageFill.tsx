"use client";

import { useEffect } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { isStaticLanguage } from "@/lib/i18n/strings";

// Mends an AI-added language quietly: once per visit and language, a signed-in
// member's page asks the server to translate any interface strings that language
// is still missing (new ones added to the hub later, or ones that failed before),
// a block at a time, then reloads the strings. It never blocks or changes the
// page: until a string is filled in the reader just sees English for it, and
// any failure (busy, paused for today, rate limit) simply stops the loop.
// Signed-out visitors never start it (it uses the hub AI).
const tried = new Set<string>();
const MAX_BLOCKS = 30;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function UiLanguageFill() {
  const { user, hydrated } = useAuth();
  const { lang, reloadStrings } = useLanguage();

  useEffect(() => {
    if (!hydrated || !user || isStaticLanguage(lang) || tried.has(lang)) return;
    tried.add(lang);
    (async () => {
      let changed = false;
      for (let i = 0; i < MAX_BLOCKS; i++) {
        const res = await fetch("/api/i18n/fill", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ lang }),
        }).catch(() => null);
        const d = res && res.ok ? ((await res.json().catch(() => null)) as { ok?: boolean; filled?: number; remaining?: number; paused?: boolean } | null) : null;
        if (!d?.ok) break;
        if ((d.filled ?? 0) > 0) changed = true;
        if (d.paused || !d.filled || !d.remaining) break;
        await wait(1500);
      }
      if (changed) await reloadStrings();
    })();
  }, [hydrated, user, lang, reloadStrings]);

  return null;
}
