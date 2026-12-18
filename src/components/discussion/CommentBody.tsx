"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLanguage } from "@/contexts/LanguageContext";

// A comment that is longer than 5 lines is folded to 5 lines with a "Show more" button.
// When it is open, the same button says "Show less" (Dec 18, 2026). Short comments show as before.
export function CommentBody({ children }: { children: ReactNode }) {
  const { t } = useLanguage();
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => {
      // Measure while folded; when open, keep the button so it can fold again.
      if (!el.classList.contains("comment-clamp")) return;
      setLong(el.scrollHeight > el.clientHeight + 2);
    };
    check();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
    ro?.observe(el);
    // Translations can arrive later and change the height.
    const mo = new MutationObserver(check);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => { ro?.disconnect(); mo.disconnect(); };
  }, [open]);

  return (
    <>
      <div ref={ref} className={open ? undefined : "comment-clamp"}>{children}</div>
      {(long || open) && (
        <p className="tiny" style={{ margin: "2px 0 0" }}>
          <button type="button" className="link-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? t("discussion.showLess") : t("discussion.showMore")}
          </button>
        </p>
      )}
    </>
  );
}
