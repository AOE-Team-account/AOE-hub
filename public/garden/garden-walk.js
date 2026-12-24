import { createGardenPrecipitation } from "./garden-rain.js?v=garden-finish-weather";
import { createGardenRenderer, gardenStops, chapterStops, journeyLength, walkLength } from "./garden-renderer.js?v=garden-finish-weather";
import { carouselStart, createSectionCarousel } from "./garden-carousel.js?v=woodland-light";
import { createGardenClimate } from "./garden-seasons.js?v=garden-finish-weather";

const root = document.documentElement;
const journey = document.querySelector(".journey");
const world = journey.querySelector(".journey-world");
const walk = journey.querySelector(".garden-walk");
const climateMenu = walk.querySelector(".garden-climate");
const climate = createGardenClimate(climateMenu, invalidate);
const climatePalette = [
  [239, 244, 218, 62, 92, 63],
  [225, 240, 205, 38, 85, 65],
  [251, 227, 190, 101, 57, 35],
  [226, 239, 241, 43, 70, 78]
];
const weatherPanels = journey.querySelectorAll(".chapter-camera, .chapter-discovery, .carousel-paper, .carousel-controls, .walk-dialog, .walk-tray");
for (const panel of [...weatherPanels, ...document.querySelectorAll(".journal-dialog")]) {
  const weatherEdge = document.createElement("span");
  weatherEdge.className = "garden-weather-edge";
  weatherEdge.setAttribute("aria-hidden", "true");
  panel.append(weatherEdge);
}
const frame = walk.querySelector(".walk-frame");
const carousel = createSectionCarousel(frame, routeTo);
const canvas = world.querySelector(".walk-canvas");
const tray = walk.querySelector(".walk-tray");
const markerGroup = walk.querySelector(".walk-markers");
const markers = [...walk.querySelectorAll("[data-discovery]")];
const portal = walk.querySelector(".walk-portal");
const landmarkNote = world.querySelector(".landmark-note");
const stops = [...walk.querySelectorAll(".walk-stop")];
const stopRoute = walk.querySelector(".walk-route");
const openButton = walk.querySelector(".walk-open");
const walkMotion = walk.querySelector(".walk-motion");
const siteMotion = document.querySelector(".motion-toggle");
const dialog = walk.querySelector(".walk-dialog");
const drawPrecipitation = createGardenPrecipitation(journey, dialog);
const dialogTitle = dialog.querySelector("h3");
const panels = [...dialog.querySelectorAll(".walk-discovery")];
const chapters = [...journey.querySelectorAll(".road-chapter")];
const chapterButtons = [...journey.querySelectorAll("[data-chapter-note]")];
const journal = document.querySelector(".journal-dialog");
const journalButtons = [...document.querySelectorAll(".journal-open")];
const journalEntries = [...journal.querySelectorAll("[data-journal-note]")];
const counters = document.querySelectorAll(".journal-count");
const dock = document.querySelector(".journey-dock");
const nextStop = dock.querySelector(".journey-next");
const maxNotes = journalEntries.length;
const journalKey = "aoehub.trailJournal";
const found = new Set();

try {
  const saved = JSON.parse(localStorage.getItem(journalKey) ?? "[]");
  if (Array.isArray(saved)) {
    for (const index of saved) {
      if (Number.isInteger(index) && index >= 0 && index < maxNotes) found.add(index);
    }
  }
} catch {
  // The current visit can still collect field notes.
}

let renderer;
let started = false;
let nearJourney = false;
let animationFrame = 0;
let metrics;
let activeStop = -1;
let activeChapter = -2;
let markedChapter = -1;
let selectedStop = 0;
let openedStop = 0;
let distance = 0;
let drawnDistance = -1;
let needsDraw = true;
let enteredWalk = false;
let rememberWalk = false;
let lastRendered = -Infinity;
let lastInteraction = performance.now();
const IDLE_MS = 4000;
let lensZoom = 0;
let burstStart = -Infinity;
let returnToJournal = false;
let previousMotion = root.dataset.motion;
let openingStarted;
let archTravel;
let swipeStart;
let ignoreTapUntil = 0;

const clamp = (value) => Math.min(1, Math.max(0, value));
const ease = (value) => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};
const isMoving = () => renderer && root.dataset.motion === "on";
const stickyTop = () => Number.parseFloat(getComputedStyle(world).top) || 0;
const pageTop = (element) => window.scrollY + element.getBoundingClientRect().top;

function refreshMetrics() {
  const top = stickyTop();
  const start = pageTop(walk) - top;
  const view = frame.offsetHeight;
  const gardenEnd = start + Math.max(1, walk.offsetHeight - view);
  const scenes = chapters.map((chapter, index) => ({
    chapter,
    page: pageTop(chapter) - top,
    length: chapter.offsetHeight,
    distance: chapterStops[index].camera
  }));
  const carouselPage = start + (gardenEnd - start) * .65;
  const end = pageTop(journey) + journey.offsetHeight - view - top;
  metrics = {
    top,
    start,
    view,
    gardenEnd,
    end,
    width: world.clientWidth,
    height: world.clientHeight,
    scenes,
    knots: [{ page: start, distance: 0 }, { page: carouselPage, distance: carouselStart },
      { page: gardenEnd, distance: walkLength },
      ...scenes, { page: Math.max(end, scenes.at(-1).page + 1), distance: journeyLength }]
  };
}

function distanceAt(page) {
  const { knots } = metrics;
  const next = knots.findIndex((knot) => page < knot.page);
  if (next === 0) return 0;
  if (next < 0) return journeyLength;
  const a = knots[next - 1], b = knots[next];
  const position = clamp((page - a.page) / Math.max(1, b.page - a.page));
  const easing = next <= 2 ? position : position * .65 + position * position * (3 - 2 * position) * .35;
  return a.distance + (b.distance - a.distance) * easing;
}

function chooseStop(index) {
  if (index === activeStop) return;
  activeStop = index;
  stops.forEach((button, stop) => {
    if (stop === index) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  });
}

function setChapter(index, visible) {
  dock.hidden = !visible;
  if (index === activeChapter) return;
  activeChapter = index;
  const next = chapters[index + 1];
  nextStop.hidden = !next;
  if (next) nextStop.href = "#" + next.id;
}

function updateMarkers(projected, inGarden) {
  const narrow = metrics.width < 650;
  const arch = projected.entrance;
  const showArch = inGarden && isMoving() && distance < 2.8 && arch && arch.x > .13 && arch.x < .87;
  portal.hidden = !showArch;
  if (showArch) {
    portal.style.left = `${arch.x * 100}%`;
    portal.style.top = `${arch.y * 100}%`;
  }
  for (const [index, marker] of markers.entries()) {
    const point = projected.stops[index];
    const visible = inGarden && !showArch && !frame.classList.contains("has-section-carousel") && point && point.depth < 8.9 &&
      point.x > (narrow ? .1 : .06) && point.x < (narrow ? .9 : .94) && point.y > .21 && point.y < .72;
    marker.hidden = !visible;
    if (visible) {
      marker.style.left = `${point.x * 100}%`;
      marker.style.top = `${point.y * 100}%`;
    }
  }
  const chapter = Math.max(0, activeChapter);
  const point = projected.chapters[chapter];
  const viewportSide = chapterStops[chapter].side;
  const clearSide = narrow || (viewportSide < 0 ? point?.x < .37 : point?.x > .61);
  const markerVisible = !inGarden && isMoving() && point && clearSide && point.depth < 8.3 &&
    point.x > .12 && point.x < .88 && point.y > .15 && point.y < (narrow ? .45 : .67);
  landmarkNote.hidden = !markerVisible;
  if (markerVisible) {
    markedChapter = chapter;
    landmarkNote.style.left = `${point.x * 100}%`;
    landmarkNote.style.top = `${point.y * 100}%`;
    landmarkNote.classList.toggle("is-found", found.has(chapter + gardenStops.length));
  }
}

function draw(now) {
  animationFrame = 0;
  if (!nearJourney) return;
  if (!metrics) refreshMetrics();
  if (archTravel && isMoving()) {
    const fraction = clamp((now - archTravel.start) / 2450);
    const amount = ease(fraction);
    window.scrollTo({ top: archTravel.from + (archTravel.to - archTravel.from) * amount, behavior: "instant" });
    if (fraction === 1) archTravel = undefined;
  }
  const page = window.scrollY;
  const moving = Boolean(isMoving());
  const bottom = metrics.end + metrics.view;
  const visible = page + innerHeight > metrics.start + metrics.top && page < bottom;
  const inGarden = page < metrics.gardenEnd + metrics.view * .66;
  enteredWalk = inGarden && page >= metrics.start - 3;
  const index = metrics.scenes.findLastIndex((scene) => scene.page <= page + metrics.view * .23);
  const beforeFooter = page + innerHeight < bottom + metrics.top - 18;
  setChapter(index, visible && !inGarden && beforeFooter);
  world.classList.toggle("is-past-garden", !moving && !inGarden);
  if (!visible) {
    drawPrecipitation(now, 0, 0, false, false);
    return;
  }
  const climateFrame = climate.sample(now, moving);
  const winter = climateFrame.seasons[3];
  const snow = climateFrame.weather[2];
  const rain = climateFrame.weather[1];
  drawPrecipitation(now, rain, snow, moving, visible);
  const paint = climatePalette[0].map((_, channel) =>
    Math.round(climatePalette.reduce((value, color, season) => value + color[channel] * climateFrame.seasons[season], 0)));
  const climateStyle = root.style;
  climateStyle.setProperty("--garden-snow", Math.max(winter * .46 * (1 - rain * .84), snow).toFixed(3));
  climateStyle.setProperty("--garden-winter", winter.toFixed(3));
  climateStyle.setProperty("--garden-autumn", climateFrame.seasons[2].toFixed(3));
  climateStyle.setProperty("--garden-rain", rain.toFixed(3));
  climateStyle.setProperty("--garden-paper", `rgb(${paint.slice(0, 3).join(" ")})`);
  climateStyle.setProperty("--garden-ink", `rgb(${paint.slice(3).join(" ")})`);
  if (!moving && !inGarden && !dialog.open) return;

  const target = moving ? distanceAt(page) : gardenStops[selectedStop].camera;
  const interpolate = moving && drawnDistance >= 0;
  distance = interpolate && Math.abs(target - distance) > .015 ? distance + (target - distance) * .20 : target;
  let nearest = 0;
  for (let i = 1; i < gardenStops.length; i++) {
    if (Math.abs(gardenStops[i].camera - distance) < Math.abs(gardenStops[nearest].camera - distance)) nearest = i;
  }
  chooseStop(moving ? nearest : selectedStop);
  frame.style.setProperty("--walk-progress", String(clamp(target / walkLength)));
  carousel.update(distance, moving && inGarden);
  const retreat = moving ? clamp((page - metrics.gardenEnd) / (metrics.view * .79)) : 0;
  frame.style.setProperty("--garden-fade", String(1 - retreat));
  if (moving) {
    for (const i of [index, index + 1]) {
      const scene = metrics.scenes[i];
      if (!scene) continue;
      const phase = clamp((page - scene.page + metrics.view * .43) / Math.max(metrics.view, scene.length * .76));
      scene.chapter.style.setProperty("--chapter-progress", phase.toFixed(3));
    }
    journey.style.setProperty("--world-progress", String(clamp(distance / journeyLength)));
  }

  const activeAmbient = moving && !document.hidden && (now - lastInteraction < IDLE_MS);
  const inspectedGardenObject = dialog.open && openedStop < gardenStops.length;
  const zoomTarget = moving && inspectedGardenObject ? 1 : 0;
  lensZoom = !moving || Math.abs(zoomTarget - lensZoom) < .009 ? zoomTarget : lensZoom + (zoomTarget - lensZoom) * .14;
  const burst = moving && openedStop < gardenStops.length ? Math.max(0, 1 - (now - burstStart) / 930) : 0;
  const passage = moving ? ease((distance - 1.72) / 2.03) * (1 - ease((distance - 3.71) / 1.1)) : 0;
  const wash = moving ? Math.max(0, 1 - Math.abs(distance - 3.78) / .93) : 0;
  if (moving && distance < 3 && openingStarted === undefined && page >= metrics.start - metrics.view * .34) openingStarted = now;
  const aperture = openingStarted === undefined || !moving ? 1 : .10 + .90 * ease((now - openingStarted) / 1130);
  frame.style.setProperty("--portal-iris", aperture.toFixed(3));
  frame.style.setProperty("--portal-pass", passage.toFixed(3));
  frame.style.setProperty("--threshold-light", String(wash * wash * .58));

  // Paused or reduced motion: draw a still picture only when something changed, never animate.
  const stillScene = !moving && !needsDraw && Math.abs(drawnDistance - distance) <= .006;
  const frameGap = qualityLevel > 0 ? 66 : 30;
  if (renderer && !stillScene && (needsDraw || Math.abs(drawnDistance - distance) > .006 || ((activeAmbient || (moving && climateFrame.changing)) && now - lastRendered > frameGap))) {
    const renderStart = performance.now();
    const points = renderer.render(distance, metrics.width, metrics.height, {
      time: moving ? (now / 1000) % 1800 : 0,
      zoom: lensZoom,
      inspection: inspectedGardenObject || lensZoom > 0 || burst > 0 ? openedStop : -1,
      burst, aperture, passage,
      seasons: climateFrame.seasons,
      weather: climateFrame.weather
    });
    const backdrop = points.backdrop;
    world.style.setProperty("--backdrop-x", `${backdrop.x.toFixed(2)}%`);
    world.style.setProperty("--backdrop-y", `${backdrop.y.toFixed(2)}%`);
    world.style.setProperty("--backdrop-scale", backdrop.scale.toFixed(3));
    updateMarkers(points, inGarden);
    drawnDistance = distance;
    lastRendered = now;
    needsDraw = false;
    noteRenderCost(performance.now() - renderStart);
  }
  if (moving && (activeAmbient || climateFrame.changing || archTravel || distance !== target || lensZoom !== zoomTarget)) queueDraw();
}

// ---- Performance safeguard -------------------------------------------------
// Watches real frame times. On a machine that draws slowly it first lowers the
// 3D resolution and frame rate, then switches to the still garden picture so
// menus and buttons always respond. Fast machines keep the full look.
let qualityLevel = 0;
let slowStrikes = 0;
let paintedFrames = 0;
let watchStart = 0;
let watchFrames = 0;
let watchSlow = 0;
let watchLast = 0;
let watching = false;

function watchPerformance() {
  if (watching || qualityLevel >= 2 || !renderer) return;
  watching = true;
  watchStart = performance.now();
  watchFrames = 0;
  watchSlow = 0;
  watchLast = 0;
  watchFramesSeen = 0;
  requestAnimationFrame(sampleFrame);
  // Frames can stall for many seconds on a slow machine; a timer still notices.
  clearTimeout(watchTimer);
  watchTimer = setTimeout(() => {
    if (!watching || document.hidden) return;
    const sinceLastFrame = performance.now() - (watchLast || watchStart);
    if (watchFramesSeen < 4 || sinceLastFrame > 700) { watching = false; judge(true); }
  }, 2600);
}
let watchTimer = 0;
let watchFramesSeen = 0;

function sampleFrame(now) {
  if (!renderer || qualityLevel >= 2) { watching = false; return; }
  if (watchLast) {
    const gap = now - watchLast;
    watchFrames++;
    if (gap > 50) watchSlow++;
  }
  watchLast = now;
  watchFramesSeen = watchFrames;
  if (now - watchStart < 1600) {
    requestAnimationFrame(sampleFrame);
    return;
  }
  watching = false;
  clearTimeout(watchTimer);
  // Ignore samples taken while the tab was in the background.
  if (document.hidden) return;
  // Very slow machines may deliver only one or two frames in this window.
  if (watchFrames < 4) { judge(true); return; }
  judge(watchSlow / watchFrames > .5);
}

function noteRenderCost(ms) {
  paintedFrames++;
  if (qualityLevel >= 2) return;
  if (ms > 220 && paintedFrames > 1) judge(true);
}

function judge(slow) {
  if (!slow) { slowStrikes = 0; return; }
  slowStrikes++;
  if (qualityLevel === 0) {
    qualityLevel = 1;
    renderer?.setQuality?.(.6);
    journey.dataset.gardenQuality = "low";
    needsDraw = true;
    queueDraw();
  } else if (slowStrikes >= 2) {
    useStillGarden();
    return;
  }
  // Check again during use.
  setTimeout(watchPerformance, 1200);
}

function useStillGarden() {
  qualityLevel = 2;
  const old = renderer;
  renderer = null;
  selectedStop = Math.max(0, activeStop);
  carousel.update(0, false);
  walk.dataset.walk = "fallback";
  journey.dataset.world = "fallback";
  journey.dataset.gardenQuality = "still";
  markerGroup.hidden = true;
  landmarkNote.hidden = true;
  walkMotion.hidden = true;
  drawPrecipitation(performance.now(), 0, 0, false, false);
  metrics = undefined;
  if (enteredWalk) routeTo(0, "instant");
}
// ---------------------------------------------------------------------------

// Ongoing check during use: if animation frames stop arriving for a long time,
// the machine is struggling, so step down even when earlier checks looked fine.
let lastFrameSeen = performance.now();
function heartbeat(now) {
  lastFrameSeen = now;
  if (qualityLevel < 2 && renderer) requestAnimationFrame(heartbeat);
  else heartbeatActive = false;
}

// Start the heartbeat only once the 3D renderer exists. Starting it at page load
// let it stop straight away (no renderer yet), so lastFrameSeen froze and the
// first check after the garden turned on wrongly switched to the still picture.
let heartbeatActive = false;
function startHeartbeat() {
  if (heartbeatActive || qualityLevel >= 2 || !renderer) return;
  heartbeatActive = true;
  lastFrameSeen = performance.now();
  requestAnimationFrame(heartbeat);
}
setInterval(() => {
  if (document.hidden || qualityLevel >= 2 || !renderer || watching) return;
  if (performance.now() - lastFrameSeen > 1000) judge(true);
}, 1000);


function markDirty() {
  needsDraw = true;
  queueDraw();
}

function wakeGarden() {
  lastInteraction = performance.now();
  queueDraw();
}

function queueDraw() {
  if (nearJourney && !animationFrame) animationFrame = requestAnimationFrame(draw);
}

function invalidate() {
  metrics = undefined;
  needsDraw = true;
  queueDraw();
}

function scrollAt(distanceAlongPath) {
  if (!metrics) refreshMetrics();
  const segment = distanceAlongPath <= carouselStart ? 0 : 1;
  const a = metrics.knots[segment], b = metrics.knots[segment + 1];
  const progress = clamp((distanceAlongPath - a.distance) / (b.distance - a.distance));
  return a.page + (b.page - a.page) * progress;
}

function routeTo(distanceAlongPath, behavior) {
  archTravel = undefined;
  window.scrollTo({ top: scrollAt(distanceAlongPath), behavior });
}

function selectStop(index) {
  selectedStop = index;
  routeTo(isMoving() ? gardenStops[index].camera : 0, isMoving() ? "smooth" : "instant");
  queueDraw();
}

function updateJournal() {
  for (const counter of counters) counter.textContent = `${found.size}/${maxNotes}`;
  for (const entry of journalEntries) {
    const row = entry.closest("li");
    row.classList.toggle("is-found", found.has(Number(entry.dataset.journalNote)));
  }
  for (const control of chapterButtons) {
    control.classList.toggle("is-found", found.has(Number(control.dataset.chapterNote)));
  }
}

function showDiscovery(index, fromJournal = false) {
  openedStop = index;
  returnToJournal = fromJournal;
  burstStart = performance.now();
  dialog.dataset.discovery = index;
  dialogTitle.textContent = journalEntries[index].textContent.trim();
  panels.forEach((panel, number) => { panel.hidden = number !== index; });
  if (!found.has(index)) {
    found.add(index);
    try {
      localStorage.setItem(journalKey, JSON.stringify([...found]));
    } catch {
      // Notes remain available until the page reloads.
    }
    updateJournal();
  }
  dialog.showModal();
  queueDraw();
}


// Before any 3D work: machines that draw WebGL in software (no graphics chip,
// remote desktops, some virtual machines) get the still garden picture straight
// away, so the heavy first 3D draw never starts and menus stay responsive.
function usesSoftwareGraphics() {
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl") || probe.getContext("experimental-webgl");
    if (!gl) return false;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = String((info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  } catch {
    return false;
  }
}

function start() {
  if (started) return;
  started = true;
  const anchor = document.getElementById(location.hash.slice(1));
  const keepAnchor = anchor?.matches(".road-chapter") &&
    Math.abs(anchor.getBoundingClientRect().top - stickyTop()) < innerHeight * .24;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const software = usesSoftwareGraphics();
  const fewCores = (navigator.hardwareConcurrency || 8) <= 2;
  if (software || (reduced && fewCores)) {
    // Still picture from the start; the WebGL renderer is never created.
    walk.dataset.walk = "fallback";
    journey.dataset.world = "fallback";
    journey.dataset.gardenQuality = "still";
    markerGroup.hidden = true;
    tray.hidden = false;
    chooseStop(0);
    if (keepAnchor) window.scrollTo({ top: pageTop(anchor) - stickyTop(), behavior: "instant" });
    // Still picture: still load Automatic season & weather from the hub's own /api/weather.
    climate.refresh();
    return;
  }
  try {
    renderer = createGardenRenderer(canvas, markDirty);
  } catch (error) {
    console.warn("The garden is using its still-image fallback.", error);
    renderer = null;
  }
  walk.dataset.walk = renderer ? "live" : "fallback";
  journey.dataset.world = renderer ? "live" : "fallback";
  markerGroup.hidden = !renderer;
  if (renderer) {
    startHeartbeat();
    watchPerformance();
  }
  climate.refresh();
  tray.hidden = false;
  chooseStop(0);
  if (keepAnchor) window.scrollTo({ top: pageTop(anchor) - stickyTop(), behavior: "instant" });
  invalidate();
}

document.addEventListener("pointerdown", (event) => {
  if (climateMenu.open && !climateMenu.contains(event.target)) climateMenu.open = false;
});
function positionClimateMenu() {
  if (!climateMenu.open) return;
  const panel = climateMenu.querySelector(".garden-climate-panel");
  const trigger = climateMenu.getBoundingClientRect();
  const spaceBelow = innerHeight - trigger.bottom;
  const panelLeft = trigger.right - panel.offsetWidth;
  const visibleLeft = Math.max(12, Math.min(panelLeft, innerWidth - panel.offsetWidth - 12));
  climateMenu.classList.toggle("opens-up", spaceBelow < panel.offsetHeight + 12 && trigger.top > spaceBelow);
  panel.style.setProperty("--climate-menu-shift", `${visibleLeft - panelLeft}px`);
}
climateMenu.addEventListener("toggle", positionClimateMenu);
window.addEventListener("resize", positionClimateMenu);
window.addEventListener("scroll", positionClimateMenu, { passive: true });
climateMenu.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !climateMenu.open || event.target.matches("select")) return;
  climateMenu.open = false;
  climateMenu.querySelector("summary").focus();
});

stops.forEach((button, index) => button.addEventListener("click", () => selectStop(index)));
markers.forEach((button, index) => button.addEventListener("click", () => showDiscovery(index)));
portal.addEventListener("click", () => {
  if (!isMoving()) {
    selectStop(0);
    return;
  }
  const now = performance.now();
  openingStarted ??= now - 840;
  archTravel = { start: now, from: window.scrollY, to: scrollAt(carouselStart) };
  carousel.enter();
  queueDraw();
});
openButton.addEventListener("click", () => showDiscovery(Math.max(0, activeStop)));
landmarkNote.addEventListener("click", () => {
  if (markedChapter >= 0) showDiscovery(markedChapter + gardenStops.length);
});
for (const button of chapterButtons) {
  button.hidden = false;
  button.addEventListener("click", () => showDiscovery(Number(button.dataset.chapterNote)));
}
for (const button of journalButtons) {
  button.hidden = false;
  button.addEventListener("click", () => journal.showModal());
}
for (const button of journalEntries) {
  button.addEventListener("click", () => {
    const index = Number(button.dataset.journalNote);
    journal.close();
    if (found.has(index)) showDiscovery(index, true);
    else if (index < gardenStops.length) selectStop(index);
    else {
      const targetChapter = chapters[index - gardenStops.length];
      if (targetChapter) {
        const nextHash = "#" + targetChapter.id;
        if (location.hash !== nextHash) history.replaceState(null, "", nextHash);
        targetChapter.scrollIntoView({ behavior: isMoving() ? "smooth" : "instant" });
      }
    }
  });
}
dialog.addEventListener("close", () => {
  if (returnToJournal) {
    journal.showModal();
    journalEntries[openedStop]?.focus({ preventScroll:true });
  }
  returnToJournal = false;
  queueDraw();
});
for (const link of dialog.querySelectorAll("a")) {
  link.addEventListener("click", () => {
    returnToJournal = false;
    dialog.close();
  });
}
walkMotion.addEventListener("click", () => {
  rememberWalk = true;
  siteMotion.click();
});
updateJournal();

function focusStop(index) {
  stops[index].focus({ preventScroll: true });
  selectStop(index);
}

stopRoute.addEventListener("keydown", (event) => {
  const from = Math.max(0, stops.indexOf(document.activeElement));
  const target = {
    Home: 0,
    End: stops.length-1,
    ArrowLeft: (from-1+stops.length)%stops.length,
    ArrowRight: (from+1)%stops.length
  }[event.key];
  if (target === undefined) return;
  event.preventDefault();
  focusStop(target);
});
stopRoute.addEventListener("pointerdown", (event) => {
  if (event.pointerType === "touch" && event.isPrimary) swipeStart = { x:event.clientX,y:event.clientY,id:event.pointerId };
});
window.addEventListener("pointerup", (event) => {
  if (!swipeStart || swipeStart.id !== event.pointerId) return;
  const x = event.clientX - swipeStart.x, y = event.clientY - swipeStart.y;
  swipeStart = undefined;
  if (Math.abs(x) > 34 && Math.abs(x) > Math.abs(y) * 1.3) {
    ignoreTapUntil = performance.now() + 320;
    focusStop((Math.max(0,activeStop)+(x<0?1:-1)+stops.length)%stops.length);
  }
});
window.addEventListener("pointercancel", (event) => {
  if (swipeStart?.id === event.pointerId) swipeStart = undefined;
});
stopRoute.addEventListener("click", (event) => {
  if (event.detail && performance.now() < ignoreTapUntil) event.stopPropagation();
}, true);

function syncPreferences() {
  const changed = previousMotion !== root.dataset.motion;
  if (changed && renderer) {
    archTravel = undefined;
    carousel.cancelFocus();
    metrics = undefined;
    if (rememberWalk || enteredWalk) {
      selectedStop = Math.max(0, activeStop);
      routeTo(isMoving() ? gardenStops[selectedStop].camera : 0, "instant");
    } else if (activeChapter >= 0) {
      window.scrollTo({ top: pageTop(chapters[activeChapter]) - stickyTop(), behavior: "instant" });
    }
    drawnDistance = -1;
  }
  previousMotion = root.dataset.motion;
  rememberWalk = false;
  walkMotion.hidden = siteMotion.hidden || !renderer;
  walkMotion.textContent = siteMotion.textContent.trim();
  if (dialog.open) dialogTitle.textContent = journalEntries[openedStop].textContent.trim();
  invalidate();
}

const settings = new MutationObserver(syncPreferences);
settings.observe(root, { attributes: true, attributeFilter: ["data-motion", "lang"] });
settings.observe(siteMotion, { attributes: true, childList: true, subtree: true });

if ("IntersectionObserver" in window) {
  const visibility = new IntersectionObserver(([entry]) => {
    nearJourney = entry.isIntersecting;
    if (nearJourney) {
      start();
      syncPreferences();
    } else {
      drawPrecipitation(performance.now(), 0, 0, false, false);
      dock.hidden = true;
    }
  }, { rootMargin: "120px 0px" });
  visibility.observe(journey);
} else {
  nearJourney = true;
  start();
  syncPreferences();
}
if ("ResizeObserver" in window) {
  const layout = new ResizeObserver(invalidate);
  layout.observe(journey);
  for (const chapter of chapters) layout.observe(chapter);
}
// On narrow screens the board scrolls inside a lower panel, leaving the scene visible.
const boardPanels = chapters.map((chapter) => {
  const scroller = chapter.querySelector(".chapter-scroll");
  const content = chapter.querySelector(".chapter-content");
  const hint = chapter.querySelector(".chapter-scroll-hint");
  function sync() {
    const overflow = getComputedStyle(scroller).overflowY === "auto"
      && scroller.scrollHeight - scroller.clientHeight > 2;
    if (overflow && !scroller.hasAttribute("tabindex")) scroller.tabIndex = 0;
    else if (!overflow && scroller.hasAttribute("tabindex")) scroller.removeAttribute("tabindex");
    const hidden = !overflow || scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 3;
    if (hint.hidden !== hidden) hint.hidden = hidden;
  }
  scroller.addEventListener("scroll", sync, { passive: true });
  return { scroller, content, sync };
});
if ("ResizeObserver" in window) {
  let queued = false;
  const boardLayout = new ResizeObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      for (const panel of boardPanels) panel.sync();
    });
  });
  for (const { scroller, content } of boardPanels) {
    boardLayout.observe(scroller);
    boardLayout.observe(content);
  }
}

window.addEventListener("scroll", wakeGarden, { passive: true });
for (const input of ["wheel", "touchstart", "pointerdown"]) {
  window.addEventListener(input, () => {
    if (archTravel) carousel.cancelFocus();
    archTravel = undefined;
    wakeGarden();
  }, { passive: true });
}
window.addEventListener("keydown", (event) => {
  if (archTravel && ["PageDown", "PageUp", "Home", "End", "ArrowDown", "ArrowUp", " "].includes(event.key)) {
    archTravel = undefined;
    carousel.cancelFocus();
  }
});
window.addEventListener("resize", invalidate);
document.addEventListener("visibilitychange", () => {
  // Background tabs pause animation frames; don't count that pause as a freeze.
  if (!document.hidden && renderer && qualityLevel < 2) {
    lastFrameSeen = performance.now();
    startHeartbeat();
  }
  queueDraw();
});
document.querySelector("main").addEventListener("toggle", invalidate, true);
canvas.addEventListener("webglcontextlost", (event) => {
  event.preventDefault();
  selectedStop = Math.max(0, activeStop);
  renderer = null;
  carousel.update(0, false);
  walk.dataset.walk = "fallback";
  journey.dataset.world = "fallback";
  markerGroup.hidden = true;
  landmarkNote.hidden = true;
  walkMotion.hidden = true;
  invalidate();
  if (enteredWalk) routeTo(0, "instant");
  else if (activeChapter >= 0) chapters[activeChapter].scrollIntoView({ behavior: "instant" });
});
canvas.addEventListener("webglcontextrestored", () => {
  drawnDistance = -1;
  started = false;
  if (nearJourney) {
    start();
    syncPreferences();
  }
});
