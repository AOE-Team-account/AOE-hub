"use client";

import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  CLIMATE_STORAGE_KEY,
  isClimateMode,
  isSeasonName,
  isWeatherName,
  seasonForMonth,
  type ClimateMode,
  type SavedClimate,
  type SeasonName,
  type WeatherName,
} from "@/lib/weather/climate";

interface ClimateState {
  mode: ClimateMode;
  manualSeason: SeasonName;
  manualWeather: WeatherName;
  effectiveSeason: SeasonName;
  effectiveWeather: WeatherName;
  autoAvailable: boolean;
  setMode: (mode: ClimateMode) => void;
  setManualSeason: (season: SeasonName) => void;
  setManualWeather: (weather: WeatherName) => void;
}

const ClimateContext = createContext<ClimateState | null>(null);

function localFallbackSeason(): SeasonName {
  return seasonForMonth(new Date().getMonth(), 0);
}

const listeners = new Set<() => void>();
function emitChange() {
  for (const listener of listeners) listener();
}

function subscribeClimate(onStoreChange: () => void) {
  listeners.add(onStoreChange);
  const onStorage = (e: StorageEvent) => {
    if (e.key === CLIMATE_STORAGE_KEY || e.key === null) onStoreChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}

function getClientSnapshot(): string {
  try {
    return window.localStorage.getItem(CLIMATE_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function getServerSnapshot(): string {
  return "";
}

function parseSaved(raw: string): { mode: ClimateMode; manualSeason: SeasonName; manualWeather: WeatherName } {
  const fallbackSeason = localFallbackSeason();
  let mode: ClimateMode = "auto";
  let manualSeason: SeasonName = fallbackSeason;
  let manualWeather: WeatherName = "clear";
  if (!raw) return { mode, manualSeason, manualWeather };
  try {
    const parsed = JSON.parse(raw) as SavedClimate | null;
    if (parsed && typeof parsed === "object") {
      if (isSeasonName(parsed.season)) manualSeason = parsed.season;
      if (isWeatherName(parsed.weather)) manualWeather = parsed.weather;
      if (isClimateMode(parsed.mode)) {
        mode = parsed.mode;
      } else if (isSeasonName(parsed.season) || isWeatherName(parsed.weather)) {
        mode = "manual";
      }
    }
  } catch {
    /* ignore malformed storage */
  }
  return { mode, manualSeason, manualWeather };
}

function writeSaved(mode: ClimateMode, manualSeason: SeasonName, manualWeather: WeatherName) {
  try {
    const payload: SavedClimate =
      mode === "auto"
        ? { mode: "auto", season: "auto", weather: "auto" }
        : mode === "off"
          ? { mode: "off", season: manualSeason, weather: "clear" }
          : { mode: "manual", season: manualSeason, weather: manualWeather };
    window.localStorage.setItem(CLIMATE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage errors */
  }
  emitChange();
}

export function ClimateProvider({ children }: { children: ReactNode }) {
  // Never writes to localStorage on first landing — only reads existing choice.
  const rawSaved = useSyncExternalStore(subscribeClimate, getClientSnapshot, getServerSnapshot);
  const { mode, manualSeason, manualWeather } = parseSaved(rawSaved);

  const [autoSeason, setAutoSeason] = useState<SeasonName>(() => localFallbackSeason());
  const [autoWeather, setAutoWeather] = useState<WeatherName>("clear");
  const [autoAvailable, setAutoAvailable] = useState<boolean>(false);

  // Fetch same-origin /api/weather only when Automatic mode is active.
  useEffect(() => {
    if (mode !== "auto") return;
    let cancelled = false;
    const controller = new AbortController();
    fetch("/api/weather", { method: "GET", cache: "no-store", signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { ok?: boolean; available?: boolean; season?: unknown; weather?: unknown } | null) => {
        if (cancelled || !data || !data.ok) return;
        if (data.available && isSeasonName(data.season) && isWeatherName(data.weather)) {
          setAutoAvailable(true);
          setAutoSeason(data.season);
          setAutoWeather(data.weather);
        } else {
          setAutoAvailable(false);
          setAutoSeason(localFallbackSeason());
          setAutoWeather("clear");
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAutoAvailable(false);
          setAutoSeason(localFallbackSeason());
          setAutoWeather("clear");
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [mode]);

  const setMode = useCallback(
    (next: ClimateMode) => {
      writeSaved(next, manualSeason, manualWeather);
    },
    [manualSeason, manualWeather]
  );

  const setManualSeason = useCallback(
    (next: SeasonName) => {
      writeSaved("manual", next, manualWeather);
    },
    [manualWeather]
  );

  const setManualWeather = useCallback(
    (next: WeatherName) => {
      writeSaved("manual", manualSeason, next);
    },
    [manualSeason]
  );

  const effectiveSeason = mode === "auto" ? autoSeason : manualSeason;
  const effectiveWeather = mode === "off" ? "clear" : mode === "auto" ? autoWeather : manualWeather;

  return (
    <ClimateContext.Provider
      value={{
        mode,
        manualSeason,
        manualWeather,
        effectiveSeason,
        effectiveWeather,
        autoAvailable,
        setMode,
        setManualSeason,
        setManualWeather,
      }}
    >
      {children}
    </ClimateContext.Provider>
  );
}

export function useClimate(): ClimateState {
  const ctx = useContext(ClimateContext);
  if (!ctx) throw new Error("useClimate must be used inside ClimateProvider");
  return ctx;
}
