export type SeasonName = "spring" | "summer" | "autumn" | "winter";
export type WeatherName = "clear" | "clouds" | "rain" | "snow" | "fog";
export type ClimateMode = "auto" | "manual" | "off";

export interface SavedClimate {
  mode?: ClimateMode;
  season?: SeasonName | "auto";
  weather?: WeatherName | "auto";
}

export const CLIMATE_STORAGE_KEY = "aoehub.gardenClimate";

export const SEASONS: readonly SeasonName[] = ["spring", "summer", "autumn", "winter"] as const;
export const WEATHERS: readonly WeatherName[] = ["clear", "clouds", "rain", "snow", "fog"] as const;

export function isSeasonName(v: unknown): v is SeasonName {
  return typeof v === "string" && (SEASONS as readonly string[]).includes(v);
}

export function isWeatherName(v: unknown): v is WeatherName {
  return typeof v === "string" && (WEATHERS as readonly string[]).includes(v);
}

export function isClimateMode(v: unknown): v is ClimateMode {
  return v === "auto" || v === "manual" || v === "off";
}

/**
 * Astronomical/meteorological season for a 0-indexed month (0=Jan..11=Dec)
 * and rough latitude (negative = southern hemisphere).
 */
export function seasonForMonth(month: number, latitude = 0): SeasonName {
  const shifted = ((month + 10 + (latitude < 0 ? 6 : 0)) % 12 + 12) % 12;
  return SEASONS[Math.floor(shifted / 3)] ?? "spring";
}

/**
 * Map WMO weather interpretation code (from Open-Meteo) to our 5 weather states.
 */
export function forecastWeather(code: unknown): WeatherName | null {
  if (typeof code !== "number" || !Number.isInteger(code)) return null;
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "snow";
  if ([45, 48].includes(code)) return "fog";
  if (code >= 51) return "rain";
  return code > 1 ? "clouds" : "clear";
}

/**
 * Round latitude/longitude to a 0.25 degree (~25 km) grid cell so no exact
 * coordinates ever leave our server.
 */
export function roundCoord(value: number): number {
  return Math.round(value * 4) / 4;
}
