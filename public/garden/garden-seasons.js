const seasons = ["spring", "summer", "autumn", "winter"];
const climates = {
  clear: [0, 0, 0, 0],
  clouds: [.78, 0, 0, 0],
  rain: [.93, 1, 0, .19],
  snow: [.83, 0, 1, .22],
  fog: [.80, 0, 0, 1]
};
const seasonWeather = { spring: "clear", summer: "clear", autumn: "clouds", winter: "snow" };
const storageKey = "aoehub.gardenClimate";

export function seasonForMonth(month, latitude = 0) {
  return seasons[Math.floor(((month + 10 + (latitude < 0 ? 6 : 0)) % 12) / 3)];
}

function monthIn(timezone) {
  if (!timezone) return new Date().getMonth();
  try {
    return Number(new Intl.DateTimeFormat("en", { month: "numeric", timeZone: timezone }).format()) - 1;
  } catch {
    return new Date().getMonth();
  }
}

function forecastWeather(code) {
  if (!Number.isInteger(code)) return null;
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "snow";
  if ([45, 48].includes(code)) return "fog";
  if (code >= 51) return "rain";
  return code > 1 ? "clouds" : "clear";
}

function approximate(value) {
  return Math.round(value * 4) / 4;
}

async function request(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5100);
  try {
    const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal });
    if (!response.ok) throw new Error("Weather unavailable");
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

export function createGardenClimate(panel, invalidate) {
  const season = panel.querySelector("[data-season]");
  const weather = panel.querySelector("[data-weather]");
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
    if (seasons.includes(saved.season)) season.value = saved.season;
    if (Object.hasOwn(climates, saved.weather)) weather.value = saved.weather;
  } catch {
    // The controls also work when storage is disabled.
  }

  let local;
  let localWeather;
  let pending = false;
  let refreshAt = 0;
  let target;
  let from;
  let current;
  let started = 0;

  function desired() {
    const automaticSeason = seasonForMonth(monthIn(local?.timezone), local?.latitude);
    const name = season.value === "auto" ? automaticSeason : season.value;
    const conditions = weather.value === "auto"
      ? localWeather || seasonWeather[name]
      : weather.value;
    return [...seasons.map((item) => +(item === name)), ...climates[conditions]];
  }

  function sample(now, moving) {
    const progress = moving ? Math.min(1, Math.max(0, (now - started) / 4200)) : 1;
    const blend = progress * progress * (3 - 2 * progress);
    current = target.map((value, index) => from[index] + (value - from[index]) * blend);
    return { seasons: current.slice(0, 4), weather: current.slice(4), changing: progress < 1 };
  }

  function retarget() {
    const next = desired();
    if (next.every((value, index) => value === target[index])) return;
    const now = performance.now();
    sample(now, document.documentElement.dataset.motion === "on");
    from = current;
    target = next;
    started = now;
    invalidate();
  }

  async function refresh() {
    if (pending || weather.value !== "auto" && season.value !== "auto" || Date.now() < refreshAt) return;
    pending = true;
    try {
      if (!local) {
        const location = await request("https://get.geojs.io/v1/ip/geo.json");
        const latitude = Number.parseFloat(location.latitude);
        const longitude = Number.parseFloat(location.longitude);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
            Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new Error("Location unavailable");
        local = { latitude: approximate(latitude), longitude: approximate(longitude), timezone: location.timezone };
        retarget();
      }
      if (weather.value === "auto") {
        const query = new URLSearchParams({ latitude: local.latitude, longitude: local.longitude, current: "weather_code" });
        const forecast = await request("https://api.open-meteo.com/v1/forecast?" + query);
        localWeather = forecastWeather(forecast.current?.weather_code);
        retarget();
      }
    } catch {
      // The local calendar and manual presets remain available offline.
    } finally {
      pending = false;
      refreshAt = Date.now() + 15 * 60 * 1000;
    }
  }

  target = desired();
  from = target;
  function changed() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ season: season.value, weather: weather.value }));
    } catch {
      // Keep the selection in the current session.
    }
    retarget();
    if (weather.value === "auto" && !localWeather || season.value === "auto" && !local) {
      refreshAt = 0;
      refresh();
    }
  }

  panel.addEventListener("change", changed);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh();
  });
  setInterval(() => { if (!document.hidden) refresh(); }, 15 * 60 * 1000);
  return { sample, refresh };
}
