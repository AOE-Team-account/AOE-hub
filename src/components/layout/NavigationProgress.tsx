"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useLanguage } from "@/contexts/LanguageContext";

// A small bar at the top of the page as soon as someone clicks a link to
// another page here, so a slow connection doesn't feel like a dead click.
// It sits in the shared shell, so it also covers layouts that read cookies
// or headers (a loading.tsx in the same folder cannot show before those).
export function navigationTarget(e: MouseEvent, current: Location | URL = window.location): string | null {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const el = e.target as Element | null;
  const a = el && typeof el.closest === "function" ? el.closest("a[href]") as HTMLAnchorElement | null : null;
  if (!a) return null;
  const target = a.getAttribute("target");
  if (target && target !== "_self") return null;
  if (a.hasAttribute("download")) return null;
  let url: URL;
  try {
    url = new URL(a.href, current.href);
  } catch {
    return null;
  }
  if (url.origin !== current.origin) return null;
  if (url.pathname === current.pathname && url.search === current.search) return null;
  return url.href;
}

export function NavigationProgress() {
  const pathname = usePathname();
  const { t } = useLanguage();
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let show: ReturnType<typeof setTimeout> | null = null;
    let giveUp: ReturnType<typeof setTimeout> | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let active = false;

    function stop() {
      if (show) clearTimeout(show);
      if (giveUp) clearTimeout(giveUp);
      if (poll) clearInterval(poll);
      show = giveUp = poll = null;
      active = false;
      setPending(false);
    }

    function onClick(e: MouseEvent) {
      const next = navigationTarget(e);
      if (!next) return;
      stop();
      active = true;
      const from = window.location.href;
      // Fast navigations finish before this, so the bar doesn't flash.
      show = setTimeout(() => { if (active) setPending(true); }, 120);
      giveUp = setTimeout(stop, 15000);
      poll = setInterval(() => {
        if (window.location.href !== from) stop();
      }, 100);
    }

    // Bubble phase on window: runs after the link's own handlers.
    window.addEventListener("click", onClick);
    window.addEventListener("popstate", stop);
    window.addEventListener("pageshow", stop);
    return () => {
      window.removeEventListener("click", onClick);
      window.removeEventListener("popstate", stop);
      window.removeEventListener("pageshow", stop);
      if (show) clearTimeout(show);
      if (giveUp) clearTimeout(giveUp);
      if (poll) clearInterval(poll);
      setPending(false);
    };
  }, [pathname]);

  if (!pending) return null;
  return (
    <div className="nav-progress" role="status" aria-live="polite">
      <span className="nav-progress-bar" aria-hidden="true" />
      <span className="nav-progress-label">{t("common.loading")}</span>
    </div>
  );
}
