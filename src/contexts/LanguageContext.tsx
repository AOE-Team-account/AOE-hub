"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  EN_TABLE,
  LANGUAGE_NAMES,
  STATIC_LANGUAGES,
  isStaticLanguage,
  loadStaticTable,
  textDirection,
  translateKey,
  type TParams,
  type UiKey,
} from "@/lib/i18n/strings";
import { markLanguageChosen } from "@/lib/i18n/language-choice";
import { hasLanguageSwitchLoaders, preloadLanguageSwitch } from "@/lib/i18n/language-switch";

export interface LanguageOption {
  code: string;
  label: string;
  /** "reviewed" = written and checked by a person; "ai" = machine-translated. */
  source: "reviewed" | "ai";
}

interface LanguageContextValue {
  lang: string;
  setLang: (lang: string, opts?: { fromProfile?: boolean }) => void;
  /** Interface text in the current language (English where a string is not available yet). */
  t: (key: UiKey, params?: TParams) => string;
  languages: LanguageOption[];
  /** Re-reads the list of languages the AI has added (after one is finished). */
  refreshLanguages: () => Promise<void>;
  /** True when the current language is machine-translated, not written by a person. */
  machineTranslated: boolean;
  /** Fetches the strings of the current AI-added language again (after missing ones were filled in). */
  reloadStrings: () => Promise<void>;
  /** True briefly while the next language's UI strings are being fetched before swapping. */
  switching: boolean;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

const STORAGE_KEY = "aoehub.lang";
const COOKIE = "aoehub.lang";

const STATIC_OPTIONS: LanguageOption[] = STATIC_LANGUAGES.map((code) => ({ code, label: LANGUAGE_NAMES[code], source: "reviewed" }));

async function fetchLocaleTable(code: string): Promise<Partial<Record<UiKey, string>> | null> {
  if (code === "en") return EN_TABLE;
  if (isStaticLanguage(code)) {
    try {
      return await loadStaticTable(code);
    } catch {
      return null;
    }
  }
  try {
    const r = await fetch(`/api/i18n/strings?lang=${encodeURIComponent(code)}`);
    const d = r.ok ? await r.json() : null;
    return d?.strings ? (d.strings as Partial<Record<UiKey, string>>) : null;
  } catch {
    return null;
  }
}

export function LanguageProvider({
  children,
  initialLang,
  initialStrings,
  initialLanguages,
}: {
  children: ReactNode;
  initialLang: string;
  /** The strings of the initial non-English language, loaded on the server so the first paint is already in it. */
  initialStrings?: Record<string, string> | null;
  /** AI-added ready languages preloaded on the server so every page renders the same full menu immediately. */
  initialLanguages?: LanguageOption[];
}) {
  const router = useRouter();
  const [lang, setLangState] = useState<string>(initialLang);
  const [switching, setSwitching] = useState(false);
  const [extra, setExtra] = useState<LanguageOption[]>(() =>
    (initialLanguages ?? []).filter((l) => !isStaticLanguage(l.code))
  );
  const [tables, setTables] = useState<Record<string, Partial<Record<UiKey, string>>>>(() => ({
    en: EN_TABLE,
    ...(initialStrings && initialLang !== "en" ? { [initialLang]: initialStrings as Partial<Record<UiKey, string>> } : {}),
  }));
  const tablesRef = useRef(tables);
  useEffect(() => {
    tablesRef.current = tables;
  }, [tables]);
  const switchSeq = useRef(0);

  const refreshLanguages = useCallback(async () => {
    try {
      const r = await fetch("/api/i18n/languages", { cache: "no-store" });
      const d = r.ok ? await r.json() : null;
      if (d?.languages) setExtra((d.languages as LanguageOption[]).filter((l) => !isStaticLanguage(l.code)));
    } catch {
      /* the list just stays as it was */
    }
  }, []);

  useEffect(() => {
    if (initialLanguages && initialLanguages.length > 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refreshLanguages();
  }, [refreshLanguages, initialLanguages]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = textDirection(lang);
    if (tablesRef.current[lang]) return;
    let cancelled = false;
    fetchLocaleTable(lang).then((loaded) => {
      if (!cancelled && loaded) setTables((all) => ({ ...all, [lang]: loaded }));
    });
    return () => {
      cancelled = true;
    };
  }, [lang]);

  const reloadStrings = useCallback(async () => {
    if (isStaticLanguage(lang)) return;
    try {
      const r = await fetch(`/api/i18n/strings?lang=${encodeURIComponent(lang)}`, { cache: "no-store" });
      const d = r.ok ? await r.json() : null;
      if (d?.strings && Object.keys(d.strings).length > 0) setTables((all) => ({ ...all, [lang]: d.strings }));
    } catch {
      /* the strings just stay as they were */
    }
  }, [lang]);

  const setLang = useCallback((next: string, opts?: { fromProfile?: boolean }) => {
    const seq = ++switchSeq.current;
    const commit = () => {
      if (seq !== switchSeq.current) return;
      setSwitching(false);
      setLangState(next);
      document.documentElement.lang = next;
      document.documentElement.dir = textDirection(next);
      if (!opts?.fromProfile) markLanguageChosen();
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* storage can be blocked; the cookie below is what the server reads */
      }
      document.cookie = `${COOKIE}=${encodeURIComponent(next)}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
      // Text drawn by the server (page descriptions, panel intros) follows the cookie: draw it again.
      router.refresh();
    };

    // Load the new language's strings BEFORE swapping so the page doesn't flash English/mixed text.
    if (tablesRef.current[next] && !hasLanguageSwitchLoaders()) {
      commit();
      return;
    }
    setSwitching(true);
    const strings = tablesRef.current[next] ? Promise.resolve(null) : fetchLocaleTable(next);
    Promise.all([strings, preloadLanguageSwitch(next)]).then(([loaded]) => {
      if (seq !== switchSeq.current) return;
      if (loaded) {
        tablesRef.current = { ...tablesRef.current, [next]: loaded };
        setTables((all) => ({ ...all, [next]: loaded }));
      }
      commit();
    });
  }, [router]);

  const languages = useMemo(() => [...STATIC_OPTIONS, ...extra], [extra]);

  const value = useMemo<LanguageContextValue>(() => {
    const table = tables[lang];
    return {
      lang,
      setLang,
      t: (key, params) => translateKey(table, key, params),
      languages,
      refreshLanguages,
      machineTranslated: !isStaticLanguage(lang),
      reloadStrings,
      switching,
    };
  }, [lang, setLang, tables, languages, refreshLanguages, reloadStrings, switching]);

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const ctx = useContext(LanguageContext);
  if (!ctx) throw new Error("useLanguage must be used within LanguageProvider");
  return ctx;
}
