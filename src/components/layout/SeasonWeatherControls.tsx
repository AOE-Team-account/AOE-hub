"use client";

import { useClimate } from "@/contexts/ClimateContext";
import { SEASONS, WEATHERS, isSeasonName, isWeatherName } from "@/lib/weather/climate";
import { useLanguage } from "@/contexts/LanguageContext";
import type { UiKey } from "@/lib/i18n/strings";

// The one Season & weather control set. The top-bar Appearance menu and the
// Settings page both render this, and it reads and writes the shared
// ClimateContext (saved under "aoehub.gardenClimate"), so a change in one
// place shows in the other. It never writes storage until the visitor chooses.
export function SeasonWeatherControls({
  idPrefix,
  showTitle = true,
}: {
  idPrefix: string;
  showTitle?: boolean;
}) {
  const { mode, manualSeason, manualWeather, setMode, setManualSeason, setManualWeather } = useClimate();
  const { t } = useLanguage();
  const labelId = `${idPrefix}-climate-label`;
  const seasonId = `${idPrefix}-season`;
  const weatherId = `${idPrefix}-weather`;

  return (
    <div className="appearance-field appearance-climate">
      {showTitle && (
        <span className="appearance-field-label" id={labelId}>{t("climate.title")}</span>
      )}
      <div className="seg" role="group" aria-labelledby={showTitle ? labelId : undefined} aria-label={showTitle ? undefined : t("climate.title")}>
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
            <label className="appearance-field-label" htmlFor={seasonId}>{t("climate.season")}</label>
            <select
              id={seasonId}
              value={manualSeason}
              onChange={(e) => { if (isSeasonName(e.target.value)) setManualSeason(e.target.value); }}
            >
              {SEASONS.map((s) => (
                <option key={s} value={s}>{t(`climate.season.${s}` as UiKey)}</option>
              ))}
            </select>
          </div>
          <div className="appearance-climate-row">
            <label className="appearance-field-label" htmlFor={weatherId}>{t("climate.weather")}</label>
            <select
              id={weatherId}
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
  );
}
