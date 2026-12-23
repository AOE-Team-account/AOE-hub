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

async function request(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5100);
  try {
    // Same-origin only: the hub's own /api/weather. The visitor's IP never goes to an outside site.
    const response = await fetch(url, { credentials: "same-origin", signal: controller.signal });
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

  let localSeason;
  let localWeather;
  let pending = false;
  let refreshAt = 0;
  let target;
  let from;
  let current;
  let started = 0;

  function desired() {
    // Automatic values come from the hub's own /api/weather (local city database, returns only season and weather).
    const automaticSeason = localSeason || seasonForMonth(new Date().getMonth());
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
      const data = await request("/api/weather");
      if (data && data.ok && data.available && seasons.includes(data.season) && Object.hasOwn(climates, data.weather)) {
        localSeason = data.season;
        localWeather = data.weather;
      } else {
        // Not available: fall back to this device's calendar season and that season's usual weather.
        localSeason = undefined;
        localWeather = undefined;
      }
      retarget();
    } catch {
      // The local calendar and manual choices remain available offline.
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
    if ((weather.value === "auto" || season.value === "auto") && !localSeason) {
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
