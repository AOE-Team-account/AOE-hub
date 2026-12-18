"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { DEFAULT_THEME_KEY, THEME_PRESETS, type TextZoom } from "@/lib/theme-presets";
import { FONTS, FONT_CODES } from "@/lib/profile-look";

export type FontCode = (typeof FONT_CODES)[number];

interface ThemeContextValue {
  themeKey: string;
  setThemeKey: (key: string) => void;
  dark: boolean;
  setDark: (dark: boolean) => void;
  textZoom: TextZoom;
  setTextZoom: (zoom: TextZoom) => void;
  fontChoice: FontCode;
  setFontChoice: (font: FontCode) => void;
  resetTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

const STORAGE_KEY = "aoehub.theme";

interface StoredTheme {
  themeKey: string;
  dark: boolean;
  textZoom: TextZoom;
  fontChoice?: FontCode;
}

const CSS_VAR_NAMES = ["--bg", "--card", "--text", "--text-secondary", "--text-muted", "--border", "--accent", "--accent-link", "--accent-text"] as const;

function isFontCode(v: unknown): v is FontCode {
  return typeof v === "string" && (FONT_CODES as readonly string[]).includes(v);
}

function applyThemeToDom(themeKey: string, dark: boolean, fontChoice: FontCode) {
  const root = document.getElementById("app-root");
  const docEl = document.documentElement;
  const targets = root ? [root, docEl] : [docEl];

  for (const el of targets) el.classList.toggle("dark", dark);
  docEl.style.colorScheme = dark ? "dark" : "light";

  const preset = THEME_PRESETS[themeKey];
  const customFont = FONTS[fontChoice] || "";

  if (themeKey === DEFAULT_THEME_KEY || !preset) {
    for (const el of targets) {
      CSS_VAR_NAMES.forEach((name) => el.style.removeProperty(name));
      if (customFont) {
        el.style.setProperty("--font-body", customFont);
        el.style.setProperty("--font-heading", customFont);
        el.style.fontFamily = customFont;
      } else {
        el.style.removeProperty("--font-body");
        el.style.removeProperty("--font-heading");
        el.style.removeProperty("font-family");
      }
    }
    return;
  }

  const palette = dark ? preset.dark : preset.light;
  for (const el of targets) {
    el.style.setProperty("--bg", palette.bg);
    el.style.setProperty("--card", palette.card);
    el.style.setProperty("--text", palette.text);
    el.style.setProperty("--text-secondary", palette.textSecondary);
    el.style.setProperty("--text-muted", palette.textMuted);
    el.style.setProperty("--border", palette.border);
    el.style.setProperty("--accent", palette.accent);
    el.style.setProperty("--accent-link", palette.accentLink);
    el.style.setProperty("--accent-text", palette.accentText);
    if (customFont) {
      el.style.setProperty("--font-body", customFont);
      el.style.setProperty("--font-heading", customFont);
      el.style.fontFamily = customFont;
    } else {
      el.style.setProperty("--font-body", preset.font);
      el.style.removeProperty("--font-heading");
      el.style.fontFamily = preset.font;
    }
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [themeKey, setThemeKeyState] = useState(DEFAULT_THEME_KEY);
  const [dark, setDarkState] = useState(false);
  const [textZoom, setTextZoomState] = useState<TextZoom>(1);
  const [fontChoice, setFontChoiceState] = useState<FontCode>("default");

  // Persisted preferences live client-side only, so they can't be read
  // until after mount (avoids an SSR/client markup mismatch).
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const stored = JSON.parse(raw) as StoredTheme;
        /* eslint-disable react-hooks/set-state-in-effect */
        setThemeKeyState(stored.themeKey ?? DEFAULT_THEME_KEY);
        setDarkState(Boolean(stored.dark));
        setTextZoomState(stored.textZoom ?? 1);
        setFontChoiceState(isFontCode(stored.fontChoice) ? stored.fontChoice : "default");
        /* eslint-enable react-hooks/set-state-in-effect */
      }
    } catch {
      // ignore malformed storage
    }
  }, []);

  useEffect(() => {
    applyThemeToDom(themeKey, dark, fontChoice);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ themeKey, dark, textZoom, fontChoice }));
    } catch {
      // ignore storage failures
    }
  }, [themeKey, dark, textZoom, fontChoice]);

  const setThemeKey = useCallback((key: string) => setThemeKeyState(key), []);
  const setDark = useCallback((next: boolean) => setDarkState(next), []);
  const setTextZoom = useCallback((zoom: TextZoom) => setTextZoomState(zoom), []);
  const setFontChoice = useCallback((font: FontCode) => setFontChoiceState(isFontCode(font) ? font : "default"), []);
  const resetTheme = useCallback(() => {
    setThemeKeyState(DEFAULT_THEME_KEY);
    setDarkState(false);
    setTextZoomState(1);
    setFontChoiceState("default");
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    applyThemeToDom(DEFAULT_THEME_KEY, false, "default");
  }, []);

  const value = useMemo(
    () => ({ themeKey, setThemeKey, dark, setDark, textZoom, setTextZoom, fontChoice, setFontChoice, resetTheme }),
    [themeKey, setThemeKey, dark, setDark, textZoom, setTextZoom, fontChoice, setFontChoice, resetTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within ThemeProvider");
  return ctx;
}
