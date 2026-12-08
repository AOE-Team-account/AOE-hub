export const carouselStart = 28.1;
const carouselEnd = 32.0;
const clamp = (value) => Math.min(1, Math.max(0, value));

function smooth(value) {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
}

export function createSectionCarousel(frame, goToDistance) {
  const section = frame.querySelector(".section-carousel");
  const orbit = section.querySelector(".carousel-orbit");
  const cards = [...orbit.querySelectorAll(".carousel-card")];
  const previous = section.querySelector(".carousel-prev");
  const next = section.querySelector(".carousel-next");
  const count = section.querySelector(".carousel-position");
  let active = 0;
  let focusOnArrival = false;
  let gesture;
  let ignoreTapUntil = 0;
  let previousPosition;
  let wasEnabled;

  function move(direction) {
    const index = Math.max(0, Math.min(cards.length - 1, active + direction));
    if (index !== active) {
      goToDistance(carouselStart + (carouselEnd - carouselStart) * index / (cards.length - 1), "smooth");
    }
  }

  previous.addEventListener("click", () => move(-1));
  next.addEventListener("click", () => move(1));
  section.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    move(event.key === "ArrowRight" ? 1 : -1);
  });

  orbit.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch") gesture = { x: event.clientX, y: event.clientY };
  });
  orbit.addEventListener("pointerup", (event) => {
    if (event.pointerType !== "touch" || !gesture) return;
    const x = event.clientX - gesture.x, y = event.clientY - gesture.y;
    gesture = undefined;
    if (Math.abs(x) > 38 && Math.abs(x) > Math.abs(y) * 1.3) {
      ignoreTapUntil = performance.now() + 340;
      move(x > 0 ? -1 : 1);
    }
  });
  orbit.addEventListener("pointercancel", () => { gesture = undefined; });
  orbit.addEventListener("click", (event) => {
    if (event.detail && performance.now() < ignoreTapUntil) event.preventDefault();
  }, true);

  function update(distance, allowMotion) {
    const position = Math.round(distance * 750) / 750;
    if (position === previousPosition && allowMotion === wasEnabled && !focusOnArrival) return;
    previousPosition = position;
    wasEnabled = allowMotion;
    const spread = allowMotion ? smooth((distance - carouselStart + .75) / .75) * (1 - smooth((distance - carouselEnd) / .85)) : 0;
    const shown = spread > .025;
    section.hidden = !shown;
    frame.classList.toggle("has-section-carousel", spread > .22);
    frame.style.setProperty("--carousel-in", spread.toFixed(3));
    if (!shown) {
      section.inert = true;
      return;
    }

    section.inert = spread < .65;
    const cursor = clamp((distance - carouselStart) / (carouselEnd - carouselStart)) * (cards.length - 1);
    active = Math.round(cursor);
    previous.disabled = active === 0;
    next.disabled = active === cards.length - 1;
    count.textContent = `${active + 1} / ${cards.length}`;
    for (const [index, card] of cards.entries()) {
      const offset = (index - cursor + cards.length * 1.5) % cards.length - cards.length / 2;
      const angle = offset * .51;
      const visible = Math.abs(offset) < 2.57;
      const swing = Math.sin(angle);
      const away = 1 - Math.cos(angle);
      card.style.setProperty("--card-left", `${50 + (swing * 51) * spread}%`);
      card.style.setProperty("--card-up", `${(1 - spread) * 165 + away * 111}px`);
      card.style.setProperty("--card-depth", `${-away * 420 - (1 - spread) * 460}px`);
      card.style.setProperty("--card-bank", `${swing * 21}deg`);
      card.style.setProperty("--card-angle", `${swing * -36}deg`);
      card.style.setProperty("--card-scale", String(1 - away * .13));
      card.style.setProperty("--card-alpha", String(spread * (1 - smooth((Math.abs(offset) - 1.35) / 1.22))));
      card.style.zIndex = String(10 - Math.round(Math.abs(offset) * 3));
      card.tabIndex = visible && spread > .65 ? 0 : -1;
      card.style.pointerEvents = visible && spread > .65 ? "auto" : "none";
      if (index === active) card.setAttribute("aria-current", "true");
      else card.removeAttribute("aria-current");
    }
    if (focusOnArrival && spread > .81) {
      cards[active].focus({ preventScroll: true });
      focusOnArrival = false;
    }
  }

  return {
    update,
    enter() { focusOnArrival = true; },
    cancelFocus() { focusOnArrival = false; }
  };
}
