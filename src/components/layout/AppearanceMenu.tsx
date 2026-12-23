"use client";

import { useEffect, useRef } from "react";
import { useTheme, type FontCode } from "@/contexts/ThemeContext";
import { useClimate } from "@/contexts/ClimateContext";
import { SEASONS, WEATHERS, isSeasonName, isWeatherName } from "@/lib/weather/climate";
import { FONT_CODES } from "@/lib/profile-look";
import { THEME_SWATCH_ORDER, TEXT_ZOOM_OPTIONS, type TextZoom } from "@/lib/theme-presets";
import { useLanguage } from "@/contexts/LanguageContext";
import { useAuth } from "@/contexts/AuthContext";
import { createClient } from "@/lib/supabase/client";
import type { UiKey } from "@/lib/i18n/strings";

const ZOOM_FONT_SIZE: Record<TextZoom, number> = { 0.9: 12, 1: 15, 1.15: 18, 1.3: 21 };
const ZOOM_PERCENT: Record<TextZoom, string> = { 0.9: "90%", 1: "100%", 1.15: "115%", 1.3: "130%" };

// Header shortcut to the same saved appearance settings as the Settings page.
// Both read and write the one ThemeContext (saved under "aoehub.theme"), so a
// change here shows in Settings, and the other way round, and survives reloads.
export function AppearanceMenu({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { themeKey, setThemeKey, dark, setDark, textZoom, setTextZoom, fontChoice, setFontChoice } = useTheme();
  const { mode, manualSeason, manualWeather, setMode, setManualSeason, setManualWeather } = useClimate();
  const { t } = useLanguage();
  const { user } = useAuth();
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const focusFirst = useRef(false);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onOpenChange(false);
        btnRef.current?.focus();
      }
    }
    function onDoc(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) onOpenChange(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onDoc);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onDoc);
    };
  }, [open, onOpenChange]);

  useEffect(() => {
    if (open && focusFirst.current) {
      panelRef.current?.querySelector<HTMLElement>("button, select")?.focus();
      focusFirst.current = false;
    }
  }, [open]);

  function chooseFont(next: FontCode) {
    setFontChoice(next);
    // Same as Settings: signed-in members also save their font to their profile.
    if (user) void createClient().from("profiles").update({ post_font: next }).eq("id", user.id);
  }

  return (
    <div className="appearance-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className="appearance-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="appearance-panel"
        aria-label={t("settings.appearance")}
        onClick={(e) => {
          e.stopPropagation();
          onOpenChange(!open);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            focusFirst.current = true;
            onOpenChange(true);
          }
        }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" />
        </svg>
        <span className="appearance-label">{t("settings.appearance")}</span>
        <span className="appearance-caret" aria-hidden="true" />
      </button>
      {open && (
        <div
          id="appearance-panel"
          ref={panelRef}
          className="appearance-panel"
          role="dialog"
          aria-label={t("settings.appearance")}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="appearance-field">
            <span className="appearance-field-label" id="appearance-mode-label">{t("settings.light")} / {t("settings.dark")}</span>
            <div className="seg" role="group" aria-labelledby="appearance-mode-label">
              <button type="button" className={!dark ? "active" : ""} aria-pressed={!dark} onClick={() => setDark(false)}>{t("settings.light")}</button>
              <button type="button" className={dark ? "active" : ""} aria-pressed={dark} onClick={() => setDark(true)}>{t("settings.dark")}</button>
            </div>
          </div>
          <div className="appearance-field">
            <label className="appearance-field-label" htmlFor="appearance-theme">{t("settings.theme")}</label>
            <select id="appearance-theme" value={themeKey} onChange={(e) => setThemeKey(e.target.value)}>
              {THEME_SWATCH_ORDER.map((sw) => (
                <option key={sw.key} value={sw.key}>{t(`theme.${sw.key}` as UiKey)}</option>
              ))}
            </select>
          </div>
          <div className="appearance-field">
            <span className="appearance-field-label" id="appearance-font-label">{t("settings.font")}</span>
            <div className="seg" role="group" aria-labelledby="appearance-font-label">
              {FONT_CODES.map((code) => (
                <button key={code} type="button" className={fontChoice === code ? "active" : ""} aria-pressed={fontChoice === code} onClick={() => chooseFont(code)}>
                  {t(`profile.font.${code}` as UiKey)}
                </button>
              ))}
            </div>
          </div>
          <div className="appearance-field">
            <span className="appearance-field-label" id="appearance-size-label">{t("settings.textSize")}</span>
            <div className="seg" role="group" aria-labelledby="appearance-size-label">
              {TEXT_ZOOM_OPTIONS.map((z) => (
                <button
                  key={z}
                  type="button"
                  className={textZoom === z ? "active" : ""}
                  aria-pressed={textZoom === z}
                  aria-label={`${t("settings.textSize")} ${ZOOM_PERCENT[z]}`}
                  style={{ fontSize: ZOOM_FONT_SIZE[z] }}
                  onClick={() => setTextZoom(z)}
                >
                  A
                </button>
              ))}
            </div>
          </div>
          <div className="appearance-field appearance-climate">
            <span className="appearance-field-label" id="appearance-climate-label">{t("climate.title")}</span>
            <div className="seg" role="group" aria-labelledby="appearance-climate-label">
              <button type="button" className={mode === "auto" ? "active" : ""} aria-pressed={mode === "auto"} onClick={() => setMode("auto")}>{t("climate.auto")}</button>
              <button type="button" className={mode === "manual" ? "active" : ""} aria-pressed={mode === "manual"} onClick={() => setMode("manual")}>{t("climate.manual")}</button>
              <button type="button" className={mode === "off" ? "active" : ""} aria-pressed={mode === "off"} onClick={() => setMode("off")}>{t("climate.off")}</button>
            </div>
            {mode === "auto" && (
              <p className="appearance-climate-note">{t("climate.autoNote")}</p>
            )}
            {mode === "manual" && (
              <div className="appearance-climate-selects">
                <div className="appearance-climate-row">
                  <label className="appearance-field-label" htmlFor="appearance-season">{t("climate.season")}</label>
                  <select
                    id="appearance-season"
                    value={manualSeason}
                    onChange={(e) => { if (isSeasonName(e.target.value)) setManualSeason(e.target.value); }}
                  >
                    {SEASONS.map((s) => (
                      <option key={s} value={s}>{t(`climate.season.${s}` as UiKey)}</option>
                    ))}
                  </select>
                </div>
                <div className="appearance-climate-row">
                  <label className="appearance-field-label" htmlFor="appearance-weather">{t("climate.weather")}</label>
                  <select
                    id="appearance-weather"
                    value={manualWeather}
                    onChange={(e) => { if (isWeatherName(e.target.value)) setManualWeather(e.target.value); }}
                  >
                    {WEATHERS.map((w) => (
                      <option key={w} value={w}>{t(`climate.weather.${w}` as UiKey)}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>
          <a className="appearance-settings-link" href="/settings" onClick={() => onOpenChange(false)}>{t("nav.settings")}</a>
        </div>
      )}
    </div>
  );
}
