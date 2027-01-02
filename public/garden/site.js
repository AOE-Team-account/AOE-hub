"use strict";

const translations = {};
const textElements = document.querySelectorAll("[data-copy]");
const labelElements = document.querySelectorAll("[data-label]");
// The static English in the page keeps it readable if loading a dictionary fails.
const english = {};
for (const element of textElements) english[element.dataset.copy] = element.textContent;
for (const element of labelElements) english[element.dataset.label] = element.getAttribute("aria-label");
const descriptionElements = [...document.querySelectorAll('meta[name="description"], meta[property="og:description"]')];
const geoCredits = [...document.querySelectorAll(".geo-credit")];
english.pageTitle = document.title;
if (descriptionElements.length) english.metaDescription = descriptionElements[0].getAttribute("content");
if (geoCredits.length) english.geoCredit = geoCredits[0].textContent;

const languageSelect = document.querySelector("#header-language");
const dialog = document.querySelector("#destination");
const dialogTitle = document.querySelector("#dialog-title");
const dialogCopy = document.querySelector("#dialog-copy");
const motionToggle = document.querySelector(".motion-toggle");
const motionLabel = document.querySelector(".motion-label");
const gardenCaption = document.querySelector(".garden-caption");
let gardenMessage = "gardenPrompt";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let motionPaused = false;
try {
  motionPaused = localStorage.getItem("aoehub.motionPaused") === "true";
} catch {
  // The toggle still works when browser storage is unavailable.
}
let activeCopy = english;
let activeDialog = "";

function updateDialog() {
  const detail = activeCopy[activeDialog + "Detail"] ?? null;
  const detailKey = detail !== null ? activeDialog + "Detail" : "destinationDetail";
  renderGardenText(dialogTitle, gardenText(activeDialog), activeDialog);
  renderGardenText(dialogCopy, gardenText(detailKey), detailKey);
}

function syncMotion() {
  const enabled = !motionPaused && !reducedMotion.matches;
  document.documentElement.dataset.motion = enabled ? "on" : "off";
  motionToggle.hidden = reducedMotion.matches;
  const key = enabled ? "motionPause" : "motionResume";
  renderGardenText(motionLabel, gardenText(key), key);
}

// One key for the whole site (the app uses it too). The app names the Chinese
// languages zh-CN / zh-TW; the garden calls them zh-Hans / zh-Hant.
const LANGUAGE_KEY = "aoehub.lang";
const APP_CODE = { en: "en", "zh-Hans": "zh-CN", "zh-Hant": "zh-TW" };
const GARDEN_CODE = new Map([["zh-CN", "zh-Hans"], ["zh-TW", "zh-Hant"]]);
const RTL_LANGUAGES = new Set(["ar", "he", "fa", "ur", "ps", "sd", "yi", "dv", "ug"]);
for (const option of languageSelect.options) {
  GARDEN_CODE.set(option.value, option.value);
}

const originalContentAttributes = new Map();
function markFallbackContent(element, fallback, language = currentContentLanguage) {
  if (!element) return;
  const mode = fallback ? "fallback" : (language !== "en" ? "translated" : "original");
  if (!originalContentAttributes.has(element)) {
    if (mode === "original") return;
    originalContentAttributes.set(element, {
      lang: element.getAttribute("lang"),
      dir: element.getAttribute("dir"),
    });
  }
  const original = originalContentAttributes.get(element);
  let values = original;
  if (mode === "fallback") {
    values = { lang: "en", dir: "ltr" };
  } else if (mode === "translated") {
    values = {
      lang: language,
      dir: RTL_LANGUAGES.has(appLanguageCode(language).toLowerCase().split("-")[0]) ? "rtl" : "ltr",
    };
  }
  for (const name of ["lang", "dir"]) {
    if (values[name] === null) {
      if (element.hasAttribute(name)) element.removeAttribute(name);
    } else if (element.getAttribute(name) !== values[name]) {
      element.setAttribute(name, values[name]);
    }
  }
  if (mode === "original") originalContentAttributes.delete(element);
}

function appLanguageCode(language) {
  return Object.hasOwn(APP_CODE, language) ? APP_CODE[language] : language;
}

function saveLanguageCookie(language) {
  document.cookie = LANGUAGE_KEY + "=" + encodeURIComponent(appLanguageCode(language)) + "; path=/; max-age=31536000; samesite=lax";
}

const dictionaryCache = new Map();

function isDictionary(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function loadDictionary(code) {
  if (!dictionaryCache.has(code)) {
    const pending = (async () => {
      if (typeof fetch !== "function") return null;
      try {
        const response = await fetch("/garden/i18n/" + encodeURIComponent(code) + ".json", {
          mode: "same-origin",
          credentials: "same-origin",
          cache: "default",
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error("Dictionary unavailable");
        const value = await response.json();
        if (!isDictionary(value)) return null;
        const clean = {};
        for (const [key, text] of Object.entries(value)) {
          if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
          if (typeof text === "string" && text.trim()) {
            if (code === "en" || Object.hasOwn(english, key)) clean[key] = text;
          }
        }
        return clean;
      } catch {
        dictionaryCache.delete(code);
        return null;
      }
    })();
    dictionaryCache.set(code, pending);
  }
  return dictionaryCache.get(code);
}

// Build a few simple formatting elements without interpreting any other markup.
function renderGardenText(element, text, key) {
  if (typeof text !== "string") {
    element.textContent = "";
    return;
  }
  const source = english[key];
  const allowed = new Set(["b", "strong", "em", "i", "br"]);
  const sourceTags = typeof source === "string" ? [...source.matchAll(/<\/?(b|strong|em|i|br)\s*\/?>/g)] : [];
  if (!sourceTags.length || typeof document.createDocumentFragment !== "function") {
    element.textContent = text;
    return;
  }
  const fragment = document.createDocumentFragment();
  const stack = [fragment];
  const names = [];
  for (const part of text.split(/(<\/?[a-z]+\s*\/?>)/gi)) {
    const tag = part.match(/^<(\/?)(b|strong|em|i|br)\s*\/?>$/);
    const current = stack[stack.length - 1];
    if (tag && allowed.has(tag[2]) && sourceTags.some((m) => m[1] === tag[2])) {
      if (tag[1]) {
        if (names[names.length - 1] !== tag[2]) {
          element.textContent = text;
          return;
        }
        names.pop();
        stack.pop();
      } else {
        const child = document.createElement(tag[2]);
        current.appendChild(child);
        if (tag[2] !== "br") {
          stack.push(child);
          names.push(tag[2]);
        }
      }
    } else if (part) {
      current.appendChild(document.createTextNode(part));
    }
  }
  if (names.length) element.textContent = text;
  else element.replaceChildren(fragment);
}

let currentContentLanguage = "en";
const walkTitle = document.querySelector("#walk-dialog-title");
const walkMotionLabel = document.querySelector(".walk-motion");

function hasGardenTranslation(language, key) {
  return Object.hasOwn(translations, language)
    && Object.hasOwn(translations[language], key)
    && typeof translations[language][key] === "string";
}

function isEnglishFallback(key) {
  return currentContentLanguage !== "en" && !hasGardenTranslation(currentContentLanguage, key);
}

function gardenText(key) {
  return hasGardenTranslation(currentContentLanguage, key)
    ? translations[currentContentLanguage][key]
    : english[key];
}

function updateDynamicDirections() {
  const dialogDetail = activeCopy[activeDialog + "Detail"] !== undefined && activeCopy[activeDialog + "Detail"] !== null
    ? activeDialog + "Detail"
    : "destinationDetail";
  const dialogFallback = activeDialog ? isEnglishFallback(activeDialog) : currentContentLanguage !== "en" && !Object.hasOwn(translations, currentContentLanguage);
  markFallbackContent(dialogTitle, dialogFallback);
  markFallbackContent(dialogCopy, activeDialog ? isEnglishFallback(dialogDetail) : dialogFallback);
  const motionKey = motionPaused || reducedMotion.matches ? "motionResume" : "motionPause";
  markFallbackContent(motionLabel, isEnglishFallback(motionKey));
  markFallbackContent(walkMotionLabel, isEnglishFallback(motionKey));
  markFallbackContent(gardenCaption, isEnglishFallback(gardenMessage));
  if (walkTitle) {
    const journalEntry = [...document.querySelectorAll("[data-journal-note] [data-copy]")]
      .find((element) => element.textContent.trim() === walkTitle.textContent.trim());
    markFallbackContent(walkTitle, journalEntry
      ? isEnglishFallback(journalEntry.dataset.copy)
      : currentContentLanguage !== "en" && !Object.hasOwn(translations, currentContentLanguage));
  }
}

let languageRequest = 0;
function renderLanguage(language) {
  const appLanguage = appLanguageCode(language);
  const translated = hasGardenTranslation(language, "pageTitle");
  activeCopy = Object.assign({}, english, translations[language] || {});
  document.documentElement.lang = language;
  document.documentElement.dir = RTL_LANGUAGES.has(appLanguage.toLowerCase().split("-")[0]) ? "rtl" : "ltr";
  document.title = translated ? translations[language].pageTitle : english.pageTitle;
  for (const element of textElements) {
    const key = element.dataset.copy;
    renderGardenText(element, gardenText(key), key);
    markFallbackContent(element, isEnglishFallback(key));
  }
  // Keep sentences split across inline elements in their English reading order.
  for (const holder of document.querySelectorAll(".hero-browse, .cookie-notice p")) {
    const pieces = [...holder.querySelectorAll("[data-copy]")];
    const fallback = pieces.length > 0 && pieces.every((element) => isEnglishFallback(element.dataset.copy));
    if (fallback) markFallbackContent(holder, true);
    else markFallbackContent(holder, false, "en");
  }
  for (const credit of geoCredits) {
    renderGardenText(credit, gardenText("geoCredit"), "geoCredit");
    // Preserve the original direction of the untranslated provider credit.
    if (hasGardenTranslation(currentContentLanguage, "geoCredit")) markFallbackContent(credit, false);
    else if (document.documentElement.dir === "rtl") markFallbackContent(credit, true);
    else markFallbackContent(credit, false, "en");
  }
  for (const element of descriptionElements) {
    element.setAttribute("content", gardenText("metaDescription"));
  }
  for (const element of labelElements) {
    const key = element.dataset.label;
    element.setAttribute("aria-label", gardenText(key));
  }
  if (dialog.open) updateDialog();
  updatePlayfulCopy();
  syncMotion();
  updateDynamicDirections();
}

function setLanguage(language, persist = true) {
  language = GARDEN_CODE.has(language) ? GARDEN_CODE.get(language) : "en";
  currentContentLanguage = language;
  const request = ++languageRequest;
  const appLanguage = appLanguageCode(language);
  languageSelect.value = language;
  document.documentElement.lang = language;
  document.documentElement.dir = RTL_LANGUAGES.has(appLanguage.toLowerCase().split("-")[0]) ? "rtl" : "ltr";

  if (persist) {
    try {
      localStorage.setItem(LANGUAGE_KEY, appLanguage);
    } catch {
      // The language still works when browser storage is unavailable.
    }
  }

  if (typeof fetch !== "function") {
    renderLanguage(language);
    return Promise.resolve();
  }

  return (async () => {
    const base = await loadDictionary("en");
    if (base) Object.assign(english, base);
    if (language !== "en") {
      const dictionary = await loadDictionary(appLanguage);
      if (dictionary) translations[language] = dictionary;
      else delete translations[language];
    }
    if (request === languageRequest) renderLanguage(language);
  })();
}

if (typeof MutationObserver !== "undefined") {
  const dynamicContent = new MutationObserver(updateDynamicDirections);
  for (const element of [dialogTitle, dialogCopy, motionLabel, gardenCaption, walkTitle, walkMotionLabel]) {
    if (element) dynamicContent.observe(element, { childList: true, characterData: true, subtree: true });
  }
}

function readSavedLanguage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

let hadLanguageCookie = false;
let savedCookie = null;
try {
  const cookie = document.cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(LANGUAGE_KEY + "="));
  if (cookie) {
    hadLanguageCookie = true;
    try {
      savedCookie = decodeURIComponent(cookie.slice(LANGUAGE_KEY.length + 1));
    } catch {
      savedCookie = "";
    }
  }
} catch {
  // The saved local preference can still be used.
}

let savedLanguage = readSavedLanguage(LANGUAGE_KEY);
if (savedLanguage === null && hadLanguageCookie) savedLanguage = savedCookie;
// "aoehub.language" is the old key (garden only); read it so saved choices are not lost.
if (savedLanguage === null) savedLanguage = readSavedLanguage("aoehub.language");

if (savedLanguage !== null) {
  const language = GARDEN_CODE.has(savedLanguage) ? GARDEN_CODE.get(savedLanguage) : "en";
  setLanguage(language);
  if (!hadLanguageCookie || savedCookie === null || !GARDEN_CODE.has(savedCookie)
      || GARDEN_CODE.get(savedCookie) !== language) {
    saveLanguageCookie(language);
  }
} else {
  // Showing the default must not save a preference the visitor did not choose.
  setLanguage("en", false);
}

languageSelect.addEventListener("change", () => {
  const selected = languageSelect.value;
  const language = GARDEN_CODE.has(selected) ? GARDEN_CODE.get(selected) : "en";
  setLanguage(language);
  // The app reads this cookie on the server, so the choice carries over to the app pages.
  saveLanguageCookie(language);
});

for (const trigger of document.querySelectorAll("[data-dialog]")) {
  trigger.addEventListener("click", (event) => {
    event.preventDefault();
    activeDialog = trigger.dataset.dialog;
    updateDialog();
    dialog.showModal();
  });
}

const gardenImage = document.querySelector(".garden-image");
const hideUnavailableArt = () => {
  gardenImage.hidden = true;
  gardenCaption.hidden = true;
  for (const marker of document.querySelectorAll("[data-garden]")) marker.hidden = true;
};
gardenImage.addEventListener("error", hideUnavailableArt);
if (gardenImage.complete && !gardenImage.naturalWidth) hideUnavailableArt();

const heroStage = document.querySelector(".hero-stage");

function attachTilt(surface, target, degrees, allowTouch = false) {
  function resetTilt() {
    target.style.removeProperty("--tilt-x");
    target.style.removeProperty("--tilt-y");
  }

  surface.addEventListener("pointermove", (event) => {
    if (motionPaused || reducedMotion.matches) return;
    if (event.pointerType !== "mouse" && !(allowTouch && event.buttons)) return;
    const bounds = surface.getBoundingClientRect();
    const horizontal = (event.clientX - bounds.left) / bounds.width - .5;
    const vertical = (event.clientY - bounds.top) / bounds.height - .5;
    target.style.setProperty("--tilt-x", `${-degrees * vertical}deg`);
    target.style.setProperty("--tilt-y", `${degrees * horizontal}deg`);
  });
  for (const eventName of ["pointerleave", "pointercancel", "lostpointercapture"]) {
    surface.addEventListener(eventName, resetTilt);
  }
  return resetTilt;
}

const resetHeroTilt = attachTilt(heroStage, heroStage, 9, true);

function updateMotionPreference() {
  resetHeroTilt();
  if (motionPaused || reducedMotion.matches) {
    for (const element of document.querySelectorAll(".motion-entered")) {
      element.classList.remove("motion-entered");
    }
  }
  syncMotion();
  queueScrollFrame();
}

motionToggle.addEventListener("click", () => {
  motionPaused = !motionPaused;
  updateMotionPreference();
  try {
    localStorage.setItem("aoehub.motionPaused", String(motionPaused));
  } catch {
    // The current choice remains in effect for this visit.
  }
});
reducedMotion.addEventListener("change", updateMotionPreference);

if ("IntersectionObserver" in window) {
  const reveal = new IntersectionObserver((entries, observer) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      if (!motionPaused && !reducedMotion.matches) entry.target.classList.add("motion-entered");
      observer.unobserve(entry.target);
    }
  }, { threshold: .16 });
  for (const element of document.querySelectorAll(".hero-content, .hero-stage, .footer-main, .footer-nav")) {
    reveal.observe(element);
  }
}

function updatePlayfulCopy() {
  renderGardenText(gardenCaption, gardenText(gardenMessage), gardenMessage);
}

const interactionAnimations = new Map();
function playFeedback(element, frames, options) {
  if (motionPaused || reducedMotion.matches || !element.animate) return;
  interactionAnimations.get(element)?.cancel();
  const effect = element.animate(frames, options);
  interactionAnimations.set(element, effect);
  effect.onfinish = () => interactionAnimations.delete(element);
}

for (const prop of document.querySelectorAll("[data-garden]")) {
  prop.hidden = gardenImage.hidden;
  prop.addEventListener("click", () => {
    gardenMessage = prop.dataset.garden;
    renderGardenText(gardenCaption, gardenText(gardenMessage), gardenMessage);
    playFeedback(prop, [
      { scale: "1" },
      { scale: "1.27", translate: "0 -16px", offset: .34 },
      { scale: ".96", translate: "0 1px", offset: .72 },
      { scale: "1", translate: "0 0" }
    ], { duration: 590, easing: "cubic-bezier(.2,.65,.28,1)" });
  });
}
gardenCaption.hidden = gardenImage.hidden;

const progressBar = document.querySelector(".scroll-progress");
const header = document.querySelector(".site-header");
let headerHeightFrame = 0;
function updateHeaderHeight() {
  headerHeightFrame = 0;
  const value = `${header.offsetHeight}px`;
  const styles = document.documentElement.style;
  if (styles.getPropertyValue("--header-height") !== value) styles.setProperty("--header-height", value);
}
updateHeaderHeight();
if ("ResizeObserver" in window) {
  new ResizeObserver(() => {
    if (!headerHeightFrame) headerHeightFrame = requestAnimationFrame(updateHeaderHeight);
  }).observe(header);
}
const hero = document.querySelector(".hero");
let scrollFrame = 0;
const clamp01 = (value) => Math.min(Math.max(value, 0), 1);

function updateScroll() {
  scrollFrame = 0;
  const viewHeight = window.innerHeight;
  const scrollTop = window.scrollY;
  const maxScroll = document.documentElement.scrollHeight - viewHeight;
  progressBar.style.setProperty("--reading-progress", maxScroll > 0 ? clamp01(scrollTop / maxScroll) : 0);
  if (motionPaused || reducedMotion.matches) return;
  const heroTravel = clamp01(scrollTop / Math.max(hero.offsetHeight, 1));
  hero.style.setProperty("--hero-scroll", heroTravel.toFixed(3));

}

function queueScrollFrame() {
  if (!scrollFrame) scrollFrame = requestAnimationFrame(updateScroll);
}

function stopFeedback() {
  if (!motionPaused && !reducedMotion.matches) return;
  for (const effect of interactionAnimations.values()) effect.cancel();
  interactionAnimations.clear();
}

motionToggle.addEventListener("click", stopFeedback);
reducedMotion.addEventListener("change", stopFeedback);
window.addEventListener("scroll", queueScrollFrame, { passive: true });
window.addEventListener("resize", queueScrollFrame);
if ("ResizeObserver" in window) {
  new ResizeObserver(queueScrollFrame).observe(document.body);
}
queueScrollFrame();


const cookieNotice = document.querySelector(".cookie-notice");
const cookieKey = "aoehub.cookieNoticeDismissed";
const appCookieKey = "aoehub.cookieNotice";
try {
  cookieNotice.hidden = localStorage.getItem(cookieKey) === "true" || localStorage.getItem(appCookieKey) === "1";
} catch {
  cookieNotice.hidden = false;
}
cookieNotice.querySelector("button").addEventListener("click", () => {
  cookieNotice.hidden = true;
  try {
    localStorage.setItem(cookieKey, "true");
    localStorage.setItem(appCookieKey, "1");
  } catch {
    // Dismissal still applies for this visit.
  }
});
