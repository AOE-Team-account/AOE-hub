"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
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
  const [above, setAbove] = useState(false);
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

  useEffect(() => {
    if (!expanded) return;
    const list = listRef.current;
    const option = list?.children[activeIndex] as HTMLElement | undefined;
    if (!list || !option) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [expanded, activeIndex]);

  function openList(index = selectedIndex) {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) {
      const below = window.innerHeight - rect.bottom;
      setAbove(below < 240 && rect.top > below);
    }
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
          data-above={above ? "true" : undefined}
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
