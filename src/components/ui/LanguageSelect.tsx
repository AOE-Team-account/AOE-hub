"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { friendlyError } from "@/lib/i18n/friendly-error";
import type { UiKey } from "@/lib/i18n/strings";

const ADD = "__add__";

// Why adding a language failed (sent by /api/i18n/add), shown in the reader's own language.
const ADD_FAIL_KEYS: Record<string, UiKey> = {
  name: "lang.err.name",
  unrecognised: "lang.err.unrecognised",
  busy: "lang.err.busy",
  already: "lang.err.already",
  limit: "lang.err.limit",
  daily: "lang.err.daily",
  failed: "lang.err.failed",
};

function keepActiveOptionVisible(list: HTMLUListElement, index: number) {
  const option = list.children[index] as HTMLElement | undefined;
  if (!option) return;
  const l = list.getBoundingClientRect();
  const o = option.getBoundingClientRect();
  const top = l.top + list.clientTop;
  const bottom = top + list.clientHeight;
  if (o.top < top) list.scrollTop -= top - o.top;
  else if (o.bottom > bottom) list.scrollTop += o.bottom - bottom;
}

function positionLanguageList(list: HTMLUListElement, button: HTMLButtonElement) {
  const margin = 8;
  const gap = 4;
  const root = document.documentElement;
  const width = root.clientWidth || window.innerWidth;
  const height = root.clientHeight || window.innerHeight;
  const right = width - margin;
  const bottom = height - margin;
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)));

  for (const name of ["--language-menu-start", "--language-menu-end", "--language-menu-below", "--language-menu-above", "--language-menu-height"]) {
    list.style.removeProperty(name);
  }
  const header = list.closest<HTMLElement>(".topbar");
  const mobileHeader = !!header && window.matchMedia("(max-width: 760px)").matches;
  list.dataset.above = "false";
  list.dataset.align = header ? "end" : "start";

  const b = button.getBoundingClientRect();
  const anchor = mobileHeader && header ? header.getBoundingClientRect() : b;
  const borders = Math.max(0, list.offsetHeight - list.clientHeight);
  const desired = Math.min(list.scrollHeight + borders, 340, height * 0.6);
  const below = Math.max(0, bottom - (anchor.bottom + gap));
  const above = Math.max(0, anchor.top - gap - margin);
  const openAbove = below < desired && (above >= desired || above > below);
  let available = openAbove ? above : below;

  // If the button itself has scrolled out of view, keep the open list on screen.
  if (available < Math.min(desired, 80)) available = Math.max(0, bottom - margin);
  list.dataset.above = openAbove ? "true" : "false";
  list.style.setProperty("--language-menu-height", Math.floor(Math.min(desired, available)) + "px");

  let l = list.getBoundingClientRect();
  const rtl = getComputedStyle(list).direction === "rtl";
  let targetLeft = l.left;
  if (!mobileHeader) {
    const aligned = (align: string) => {
      const alignLeft = (align === "start") !== rtl;
      return alignLeft ? b.left : b.right - l.width;
    };
    const fits = (x: number) => x >= margin - 0.5 && x + l.width <= right + 0.5;
    let align = list.dataset.align;
    targetLeft = aligned(align);
    if (!fits(targetLeft)) {
      const opposite = align === "start" ? "end" : "start";
      if (fits(aligned(opposite))) {
        align = opposite;
        targetLeft = aligned(opposite);
      }
    }
    targetLeft = clamp(targetLeft, margin, right - l.width);
    list.dataset.align = align;
    l = list.getBoundingClientRect();
  } else {
    targetLeft = clamp(l.left, margin, right - l.width);
  }

  const dx = targetLeft - l.left;
  if (Math.abs(dx) > 0.5) {
    // Inline offsets point in different physical directions in LTR and RTL.
    const startDelta = rtl ? -dx : dx;
    if (mobileHeader) {
      list.style.setProperty("--language-menu-start", startDelta + "px");
      list.style.setProperty("--language-menu-end", -startDelta + "px");
    } else if (list.dataset.align === "end") {
      list.style.setProperty("--language-menu-end", -startDelta + "px");
    } else {
      list.style.setProperty("--language-menu-start", startDelta + "px");
    }
  }

  const currentTop = list.getBoundingClientRect().top;
  const targetTop = clamp(currentTop, margin, bottom - l.height);
  const dy = targetTop - currentTop;
  if (Math.abs(dy) > 0.5) {
    if (openAbove) list.style.setProperty("--language-menu-above", -dy + "px");
    else list.style.setProperty("--language-menu-below", dy + "px");
  }
}

/**
 * The language menu: the three written languages, any the AI has added, and
 * "Add another language…", which asks for a name and has the AI translate the
 * hub into it (a minute or so, with progress), then switches to it.
 */
export function LanguageSelect({ style }: { style?: React.CSSProperties }) {
  const { lang, setLang, t, languages, refreshLanguages } = useLanguage();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ name: string; pct: number } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const running = useRef(false);

  async function add() {
    if (running.current || !name.trim()) return;
    running.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const firstRes = await fetch("/api/i18n/add", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const first = await firstRes.json().catch(() => ({}));
      if (!first.ok) {
        // Never the server's own English text: a known reason, else a general translated message.
        setMessage(ADD_FAIL_KEYS[first.reason] ? t(ADD_FAIL_KEYS[first.reason]) : friendlyError(t, first.error, { status: firstRes.status }));
        if (first.code) {
          setLang(first.code);
          close();
        }
        return;
      }
      let language = first.language as { code: string; nativeName: string; status: string; done: number; total: number };
      let failures = 0;
      while (language.status === "building") {
        setProgress({ name: language.nativeName, pct: Math.round((language.done / Math.max(1, language.total)) * 100) });
        const step = await fetch("/api/i18n/add", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ lang: language.code }),
        })
          .then((r) => r.json())
          .catch(() => ({ ok: false }));
        if (step.ok) {
          language = step.language;
          failures = 0;
        } else {
          failures++;
          if (failures > 8) {
            setMessage(t("lang.failed"));
            return;
          }
          setMessage(t("lang.retrying"));
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
      if (language.status === "ready") {
        await refreshLanguages();
        setLang(language.code);
        close();
      } else {
        setMessage(t("lang.failed"));
      }
    } finally {
      running.current = false;
      setBusy(false);
      setProgress(null);
    }
  }

  const id = useId();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(0);
  const typed = useRef({ text: "", time: 0 });

  const options = [
    ...languages.map((l) => ({ value: l.code, label: l.label + (l.source === "ai" ? " " + t("lang.aiMark") : "") })),
    { value: ADD, label: t("lang.add") },
  ];
  const selectedIndex = Math.max(0, options.findIndex((o) => o.value === lang));
  const currentLabel = options.find((o) => o.value === lang)?.label ?? lang;
  const activeIndex = Math.min(active, options.length - 1);
  const optionId = (index: number) => id + "-option-" + index;

  useEffect(() => {
    if (!expanded) return;
    const outside = (event: PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) setExpanded(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [expanded]);

  const activeRef = useRef(activeIndex);

  useLayoutEffect(() => {
    activeRef.current = activeIndex;
    const list = listRef.current;
    if (expanded && list) keepActiveOptionVisible(list, activeIndex);
  }, [expanded, activeIndex]);

  useLayoutEffect(() => {
    if (!expanded) return;
    const update = () => {
      const list = listRef.current;
      const button = buttonRef.current;
      if (!list || !button) return;
      positionLanguageList(list, button);
      keepActiveOptionVisible(list, activeRef.current);
    };
    const onScroll = (event: Event) => {
      if (event.target === listRef.current) return;
      update();
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", onScroll, true);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    if (buttonRef.current) observer?.observe(buttonRef.current);
    const directionObserver = new MutationObserver(update);
    directionObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["dir", "lang"] });
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", onScroll, true);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
      observer?.disconnect();
      directionObserver.disconnect();
    };
  }, [expanded, languages.length, lang]);

  function openList(index = selectedIndex) {
    setActive(index);
    setExpanded(true);
  }

  function closeList() {
    setExpanded(false);
    typed.current = { text: "", time: 0 };
    buttonRef.current?.focus();
  }

  function choose(index: number) {
    const option = options[index];
    if (!option) return;
    closeList();
    if (option.value === ADD) setOpen(true);
    else if (languages.some((language) => language.code === option.value)) setLang(option.value);
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const key = event.key;
    if (event.ctrlKey || event.metaKey || (event.altKey && key !== "ArrowUp" && key !== "ArrowDown")) return;
    const last = options.length - 1;

    if (key === "Tab") {
      if (expanded) setExpanded(false);
      typed.current = { text: "", time: 0 };
      return;
    }
    if (key === "Escape") {
      if (expanded) {
        event.preventDefault();
        event.stopPropagation();
        closeList();
      }
      return;
    }
    if (key === "Enter" || key === " ") {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (expanded) choose(activeIndex);
      else {
        typed.current = { text: "", time: 0 };
        openList();
      }
      return;
    }

    const base = expanded ? activeIndex : selectedIndex;
    let next: number | null = null;
    if (key === "ArrowDown") next = event.altKey ? base : expanded ? Math.min(base + 1, last) : base;
    else if (key === "ArrowUp") {
      if (event.altKey) {
        event.preventDefault();
        if (expanded) closeList();
        return;
      }
      next = expanded ? Math.max(base - 1, 0) : base;
    } else if (key === "Home") next = 0;
    else if (key === "End") next = last;
    else if (key === "PageDown") next = Math.min(base + 10, last);
    else if (key === "PageUp") next = Math.max(base - 1, 0);

    if (next !== null) {
      event.preventDefault();
      typed.current = { text: "", time: 0 };
      if (expanded) setActive(next);
      else openList(next);
      return;
    }

    if (key.length === 1 && !event.altKey) {
      event.preventDefault();
      const now = Date.now();
      const previous = now - typed.current.time < 700 ? typed.current.text : "";
      const char = key.toLocaleLowerCase();
      const text = previous + char;
      typed.current = { text, time: now };
      const repeated = [...text].every((c) => c === char);
      const query = repeated ? char : text;
      const start = repeated ? base + 1 : base;
      for (let offset = 0; offset < options.length; offset++) {
        const index = (start + offset) % options.length;
        if (options[index].label.toLocaleLowerCase().startsWith(query)) {
          if (expanded) setActive(index);
          else openList(index);
          break;
        }
      }
    }
  }

  function close() {
    setOpen(false);
    setName("");
    setMessage(null);
  }

  return (
    <>
      <div
        className="language-select"
        ref={wrapperRef}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setExpanded(false);
        }}
      >
        <button
          ref={buttonRef}
          type="button"
          role="combobox"
          className="language-select-button"
          aria-label={t("common.language") + " — " + currentLabel}
          aria-haspopup="listbox"
          aria-expanded={expanded}
          aria-controls={id + "-listbox"}
          aria-activedescendant={expanded ? optionId(activeIndex) : undefined}
          onClick={() => {
            if (expanded) closeList();
            else openList();
          }}
          onKeyDown={onMenuKeyDown}
          style={style}
        >
          <span className="language-select-value">{currentLabel}</span>
          <span className="language-select-caret" aria-hidden="true" />
        </button>
        <ul
          ref={listRef}
          id={id + "-listbox"}
          role="listbox"
          aria-label={t("common.language")}
          className="language-select-list"
          hidden={!expanded}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={optionId(index)}
              role="option"
              aria-selected={option.value === lang}
              data-active={expanded && index === activeIndex ? "true" : undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              {option.label}
            </li>
          ))}
        </ul>
      </div>
      <Modal open={open} onClose={() => !busy && close()} ariaLabelledBy={id + "-add-title"}>
        <p id={id + "-add-title"} role="heading" aria-level={2} className="title">{t("lang.addTitle")}</p>
        <p className="muted" style={{ marginBottom: 10 }}>{t("lang.addHelp")}</p>
        <input
          aria-label={t("lang.addPlaceholder")}
          value={name}
          placeholder={t("lang.addPlaceholder")}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          maxLength={60}
        />
        {progress && <p className="tiny" style={{ marginTop: 8 }}>{t("lang.working", { name: progress.name, pct: progress.pct })}</p>}
        {message && <p className="tiny" style={{ marginTop: 8, color: "#b5471f" }}>{message}</p>}
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <Button variant="primary" onClick={add} disabled={busy || !name.trim()}>{t("lang.addGo")}</Button>
          <Button onClick={close} disabled={busy}>{t("common.cancel")}</Button>
        </div>
      </Modal>
    </>
  );
}
