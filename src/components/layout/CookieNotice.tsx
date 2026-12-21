"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useLanguage } from "@/contexts/LanguageContext";
import { rich } from "@/lib/i18n/rich";

const KEY = "aoehub.cookieNotice";
const GARDEN_KEY = "aoehub.cookieNoticeDismissed";

// An information notice, not a consent form: the hub only uses the cookies and
// browser storage it needs to work (sign-in, language, look), and no
// advertising or tracking. Shown once per browser until "Got it" is pressed.
export function CookieNotice() {
  const { t } = useLanguage();
  const [show, setShow] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let seen = false;
    try {
      seen =
        window.localStorage.getItem(KEY) === "1" ||
        window.localStorage.getItem(GARDEN_KEY) === "true";
    } catch { /* storage blocked: show it each visit */ }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!seen) setShow(true);
  }, []);

  // Keep bottom page padding in sync with the visible banner height so it
  // never covers readable article or About-page text on desktop or mobile.
  useEffect(() => {
    const root = document.documentElement;
    if (!show) {
      delete root.dataset.cookieNotice;
      root.style.removeProperty("--cookie-notice-h");
      return;
    }
    root.dataset.cookieNotice = "open";
    const el = ref.current;
    const syncHeight = () => {
      if (!el) return;
      root.style.setProperty("--cookie-notice-h", `${Math.ceil(el.getBoundingClientRect().height)}px`);
    };
    syncHeight();
    if (!el || typeof ResizeObserver === "undefined") {
      return () => {
        delete root.dataset.cookieNotice;
        root.style.removeProperty("--cookie-notice-h");
      };
    }
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => {
      ro.disconnect();
      delete root.dataset.cookieNotice;
      root.style.removeProperty("--cookie-notice-h");
    };
  }, [show]);

  if (!show) return null;
  function close() {
    try {
      window.localStorage.setItem(KEY, "1");
      window.localStorage.setItem(GARDEN_KEY, "true");
    } catch { /* ignore */ }
    setShow(false);
  }

  return (
    <div ref={ref} className="cookie-notice" role="region" aria-label={t("cookie.label")}>
      <p style={{ margin: 0 }}>
        {rich(t("cookie.body"), { a: (c) => <Link href="/policy/privacy" style={{ color: "var(--accent-link)" }}>{c}</Link> })}
      </p>
      <button type="button" className="btn small primary" onClick={close}>{t("common.gotIt")}</button>
    </div>
  );
}
