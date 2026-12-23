import { NextResponse } from "next/server";
import { visitorIpForAuth } from "@/lib/client-ip";
import { getLocalMmdbReader } from "@/lib/weather/mmdb";
import { weatherLookupLimited } from "@/lib/weather/visitor-limit";
import {
  forecastWeather,
  isSeasonName,
  isWeatherName,
  roundCoord,
  seasonForMonth,
  type SeasonName,
  type WeatherName,
} from "@/lib/weather/climate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_MMDB_PATH = "/workspace/aoe-hub-data/dbip-city-lite.mmdb";
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes per rounded 0.25-deg cell
const MAX_CACHE_CELLS = 2000;
const FETCH_TIMEOUT_MS = 4500;

interface CellCacheEntry {
  weather: WeatherName;
  expiresAt: number;
}

const cellCache = new Map<string, CellCacheEntry>();

function readCachedCell(key: string, now: number): WeatherName | null {
  const entry = cellCache.get(key);
  if (!entry) return null;
  if (now >= entry.expiresAt) {
    cellCache.delete(key);
    return null;
  }
  return entry.weather;
}

function writeCachedCell(key: string, weather: WeatherName, now: number) {
  if (cellCache.size >= MAX_CACHE_CELLS) {
    const firstKey = cellCache.keys().next().value;
    if (firstKey !== undefined) cellCache.delete(firstKey);
  }
  cellCache.set(key, { weather, expiresAt: now + CACHE_TTL_MS });
}

function monthInTimezone(tz?: string): number {
  if (!tz) return new Date().getUTCMonth();
  try {
    return Number(new Intl.DateTimeFormat("en", { month: "numeric", timeZone: tz }).format()) - 1;
  } catch {
    return new Date().getUTCMonth();
  }
}

async function fetchOpenMeteo(lat: number, lon: number): Promise<WeatherName | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    // Only rounded 0.25-degree coordinates leave the server: no IP, cookies, or referrer.
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=weather_code`;
    const res = await fetch(url, {
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { current?: { weather_code?: unknown } };
    return forecastWeather(data?.current?.weather_code);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function jsonNoStore(body: Record<string, unknown>) {
  return NextResponse.json(body, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request) {
  // Local automated-audit hook only: never active in normal production.
  const testOverride = process.env.AOEHUB_WEATHER_TEST_OVERRIDE;
  if (testOverride && (process.env.NODE_ENV !== "production" || process.env.AOEHUB_LOCAL_AUDIT === "1")) {
    try {
      const parsed = JSON.parse(testOverride) as { season?: unknown; weather?: unknown };
      if (isSeasonName(parsed.season) && isWeatherName(parsed.weather)) {
        return jsonNoStore({
          ok: true,
          available: true,
          season: parsed.season,
          weather: parsed.weather,
        });
      }
    } catch {
      /* ignore malformed local override */
    }
  }

  const fallbackSeason: SeasonName = seasonForMonth(new Date().getUTCMonth(), 0);
  const mmdbPath = (process.env.DBIP_CITY_MMDB_PATH ?? "").trim() || DEFAULT_MMDB_PATH;
  const reader = getLocalMmdbReader(mmdbPath);
  if (!reader) {
    return jsonNoStore({
      ok: true,
      available: false,
      reason: "city_db_not_installed",
      season: fallbackSeason,
      weather: "clear" as WeatherName,
    });
  }

  // Strictly read only the trusted proxy IP; never log or persist IP or location.
  const ip = visitorIpForAuth(request.headers);
  if (!ip) {
    return jsonNoStore({
      ok: true,
      available: false,
      reason: "ip_unavailable",
      season: fallbackSeason,
      weather: "clear" as WeatherName,
    });
  }

  const geo = reader.lookup(ip);
  if (!geo) {
    return jsonNoStore({
      ok: true,
      available: false,
      reason: "location_not_found",
      season: fallbackSeason,
      weather: "clear" as WeatherName,
    });
  }

  const lat = roundCoord(geo.latitude);
  const lon = roundCoord(geo.longitude);
  const season = seasonForMonth(monthInTimezone(geo.timezone), lat);
  const cellKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const now = Date.now();

  let weather = readCachedCell(cellKey, now);
  if (!weather) {
    // Only uncached cells can reach Open-Meteo, so only those count toward the limit.
    if (weatherLookupLimited(ip, now)) {
      return jsonNoStore({
        ok: true,
        available: false,
        reason: "rate_limited",
        season,
        weather: "clear" as WeatherName,
      });
    }
    weather = await fetchOpenMeteo(lat, lon);
    if (!weather) {
      return jsonNoStore({
        ok: true,
        available: false,
        reason: "forecast_unavailable",
        season,
        weather: "clear" as WeatherName,
      });
    }
    writeCachedCell(cellKey, weather, now);
  }

  return jsonNoStore({
    ok: true,
    available: true,
    season,
    weather,
  });
}
