"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { aiProvider, type AISource } from "@/lib/ai";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { friendlyError, friendlyWriteMessage } from "@/lib/i18n/friendly-error";
import { createClient } from "@/lib/supabase/client";
import type { UiKey } from "@/lib/i18n/strings";
import { otherAisFor } from "@/lib/ai/other-ais";
import { Button } from "@/components/ui/Button";
import {
  SPECIES_LIST,
  SPECIES_MAP,
  getCachedFrame,
  isAssistantSpecies,
  loadAtlas,
  requiredAtlasesFor,
  type AssistantSpecies,
} from "./companion-sprites";

interface ChatMessage {
  id: number;
  from: "ai" | "user";
  text: string;
  // When set, the text is a fixed phrase shown in the member's current language.
  key?: UiKey;
  sources?: AISource[];
  postHref?: string;
  // The question the AI could not answer, offered as a post on the Experience Board.
  escalateQuestion?: string;
  // The question was not for the hub AI: show links to other AI assistants.
  offTopic?: boolean;
  isError?: boolean;
  /** The server's signature of an AI answer and its time, sent back with the history. */
  sig?: string;
  ts?: number;
}

const SPECIES_KEY = "aoehub.assistantSpecies";
const SIZE_KEY = "aoehub.assistantSize";
const POSITION_KEY = "aoehub.assistantPosition";

const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val));

// Safe area for a dragged companion: fully on screen, below the header (which sits
// above it), and above the cookie notice while that is open, so it always stays clickable.
function safeBounds(el: HTMLElement) {
  const edge = 6;
  const header = document.querySelector<HTMLElement>(".topbar");
  const headerBottom = header ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
  let bottomLimit = window.innerHeight - edge;
  const cookie = document.querySelector<HTMLElement>(".cookie-notice");
  if (cookie) {
    const c = cookie.getBoundingClientRect();
    if (c.height > 0 && c.top < window.innerHeight) bottomLimit = Math.min(bottomLimit, c.top - edge);
  }
  const minLeft = edge;
  const maxLeft = Math.max(edge, window.innerWidth - el.offsetWidth - edge);
  const minTop = Math.max(edge, Math.ceil(headerBottom) + edge);
  const maxTop = Math.max(minTop, Math.floor(bottomLimit - el.offsetHeight));
  return { minLeft, maxLeft, minTop, maxTop };
}

function effectiveScaleFor(sizePercent: number, viewportWidth: number): number {
  const raw = clamp(sizePercent, 60, 160) / 100;
  // Keep the companion compact and capped on phones and narrow screens so it
  // does not cover post text or buttons.
  if (viewportWidth > 0 && viewportWidth <= 600) {
    return clamp(raw * 0.56, 0.44, 0.7);
  }
  return raw;
}

export function AiFab() {
  const { lang, t } = useLanguage();
  const { user, hydrated, openSignInModal } = useAuth();
  const fabRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [species, setSpecies] = useState<AssistantSpecies>("squirrel");
  const [size, setSize] = useState<number>(100);
  const [viewportWidth, setViewportWidth] = useState<number>(0);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const posRatioRef = useRef<{ x: number; y: number } | null>(null);
  const [panelPos, setPanelPos] = useState<{
    left?: string;
    right?: string;
    top?: string;
    bottom?: string;
    maxHeight?: string;
  }>({
    bottom: "100%",
    right: "0",
  });
  const [open, setOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draggingUi, setDraggingUi] = useState(false);
  const [animState, setAnimState] = useState<"idle" | "react" | "drag">("idle");
  const [atlasTick, setAtlasTick] = useState(0);

  const [messages, setMessages] = useState<ChatMessage[]>([
    { id: 0, from: "ai", text: "", key: "ai.greeting" },
  ]);
  const [input, setInput] = useState("");
  const [thinking, setThinking] = useState(false);
  // A random id for this chat window: the server signs its answers for this chat only (AOE-INF-09).
  const [chatId] = useState(() =>
    typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("")
  );

  const dragState = useRef({
    dragging: false,
    moved: false,
    direction: 1 as 1 | -1,
    startX: 0,
    startY: 0,
    startLeft: 0,
    startTop: 0,
  });
  const reactionAtRef = useRef<number>(-Infinity);
  const suppressClickUntilRef = useRef<number>(0);

  // Restore saved companion preferences after hydration.
  useEffect(() => {
    setViewportWidth(window.innerWidth);
    try {
      const savedSpecies = window.localStorage.getItem(SPECIES_KEY);
      if (isAssistantSpecies(savedSpecies)) setSpecies(savedSpecies);
      const savedSize = Number(window.localStorage.getItem(SIZE_KEY));
      if (Number.isFinite(savedSize) && savedSize >= 60 && savedSize <= 160) {
        setSize(Math.round(savedSize / 10) * 10);
      }
      const rawPoint = window.localStorage.getItem(POSITION_KEY);
      if (rawPoint) {
        const pt = JSON.parse(rawPoint) as { x?: unknown; y?: unknown } | null;
        if (pt && typeof pt.x === "number" && typeof pt.y === "number" && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          posRatioRef.current = { x: clamp(pt.x, 0, 1), y: clamp(pt.y, 0, 1) };
        }
      }
    } catch {
      /* ignore storage errors */
    }
  }, []);

  const syncSavedPosition = useCallback(() => {
    setViewportWidth(window.innerWidth);
    const ratio = posRatioRef.current;
    const el = fabRef.current;
    if (!ratio || !el) return;
    // Saved ratios use the plain on-screen range; clamp the result into the safe area
    // so an older saved position under the header or cookie notice is pulled back out.
    const maxLeft = Math.max(6, window.innerWidth - el.offsetWidth - 6);
    const maxTop = Math.max(6, window.innerHeight - el.offsetHeight - 6);
    const safe = safeBounds(el);
    setPos({
      left: clamp(ratio.x * maxLeft, safe.minLeft, safe.maxLeft),
      top: clamp(ratio.y * maxTop, safe.minTop, safe.maxTop),
    });
  }, []);

  useEffect(() => {
    syncSavedPosition();
    window.addEventListener("resize", syncSavedPosition);
    // Re-clamp when the cookie notice opens or closes or the header changes height.
    const observer = new MutationObserver(() => syncSavedPosition());
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-cookie-notice"], childList: false });
    return () => {
      window.removeEventListener("resize", syncSavedPosition);
      observer.disconnect();
    };
  }, [syncSavedPosition, size, species]);

  const computePanelPos = useCallback(() => {
    const el = fabRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const panelWidth = Math.min(320, window.innerWidth - 20);
    const targetLeftInViewport = clamp(rect.right - panelWidth, 10, Math.max(10, window.innerWidth - panelWidth - 10));
    const next: typeof panelPos = {
      left: `${Math.round(targetLeftInViewport - rect.left)}px`,
      right: "auto",
    };

    const spaceAbove = rect.top - 12;
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    if (spaceAbove >= spaceBelow) {
      next.bottom = `${Math.round(rect.height + 8)}px`;
      next.top = "auto";
      next.maxHeight = `${Math.max(220, Math.min(480, Math.floor(spaceAbove)))}px`;
    } else {
      next.top = `${Math.round(rect.height + 8)}px`;
      next.bottom = "auto";
      next.maxHeight = `${Math.max(220, Math.min(480, Math.floor(spaceBelow)))}px`;
    }
    setPanelPos(next);
  }, []);

  useEffect(() => {
    if (!open) {
      setSettingsOpen(false);
      return;
    }
    computePanelPos();
    const onResize = () => computePanelPos();
    const onPointerDownDoc = (e: PointerEvent) => {
      if (fabRef.current && !fabRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDownDoc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    window.addEventListener("resize", onResize);
    document.addEventListener("pointerdown", onPointerDownDoc);
    document.addEventListener("keydown", onKeyDownDoc);
    return () => {
      window.removeEventListener("resize", onResize);
      document.removeEventListener("pointerdown", onPointerDownDoc);
      document.removeEventListener("keydown", onKeyDownDoc);
    };
  }, [open, size, species, pos, computePanelPos]);

  // Lazy-load only the sprite sheet(s) needed by the chosen animal.
  useEffect(() => {
    const needed = requiredAtlasesFor(species);
    if (needed.length === 0) return;
    let cancelled = false;
    Promise.all(needed.map((name) => loadAtlas(name))).then(() => {
      if (!cancelled) setAtlasTick((n) => n + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [species]);

  // Draw & animate the companion canvas; respect prefers-reduced-motion and pause when tab is hidden.
  useEffect(() => {
    if (species === "classic") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let rafId = 0;
    let blinkingAt = performance.now() + 1800;

    const draw = (now: number) => {
      rafId = 0;
      if (document.hidden) return;
      const animal = SPECIES_MAP[species];
      const animate = !motionQuery.matches;
      const elapsed = now - reactionAtRef.current;
      const moving = animate && (dragState.current.moved || elapsed < 650);
      const nextAnim: "idle" | "react" | "drag" = moving ? (dragState.current.moved ? "drag" : "react") : "idle";
      setAnimState((prev) => (prev === nextAnim ? prev : nextAnim));

      const moveFrames = animal.move ?? [];
      const index = moving && moveFrames.length > 0 ? Math.floor(now / (animal.fly ? 68 : 107)) % moveFrames.length : 0;
      const pair = moving && moveFrames.length > 0 ? moveFrames[index] : animal.idle;
      const image =
        (pair ? getCachedFrame(pair[0], pair[1]) : undefined) ??
        (animal.idle ? getCachedFrame(animal.idle[0], animal.idle[1]) : undefined);

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (image) {
        const scale = Math.min(174 / image.w, 157 / image.h);
        const w = image.w * scale;
        const h = image.h * scale;
        const breath = animate ? Math.sin(now / (animal.fly ? 520 : 820)) * 0.019 : 0;
        const hop = moving ? Math.sin(now / (animal.fly ? 76 : 94)) * (animal.fly ? 3.5 : 7) : 0;
        const direction = dragState.current.direction === -1 ? -1 : 1;

        ctx.save();
        ctx.translate(120, 185 + hop);
        ctx.rotate(moving ? direction * Math.sin(now / 108) * 0.06 : 0);
        ctx.scale(direction, 1 + breath);
        ctx.shadowColor = "rgba(37, 54, 40, 0.17)";
        ctx.shadowBlur = 7;
        ctx.shadowOffsetY = 4;
        ctx.drawImage(image.source, image.x, image.y, image.w, image.h, -w / 2, -h, w, h);
        ctx.shadowColor = "transparent";

        const blink = now - blinkingAt;
        if (animate && !moving && animal.eye && blink >= 0 && blink < 147) {
          const [eyeX, eyeY] = animal.eye;
          const pixel = image.context.getImageData(
            Math.floor(image.x + image.w * (eyeX - 0.034)),
            Math.floor(image.y + image.h * (eyeY - 0.032)),
            1,
            1
          ).data;
          ctx.fillStyle = `rgba(${pixel[0]},${pixel[1]},${pixel[2]},${Math.sin((blink / 147) * Math.PI) * 0.91})`;
          ctx.beginPath();
          ctx.ellipse(
            w * (eyeX - 0.5),
            h * (eyeY - 1),
            Math.max(2, w * 0.037),
            Math.max(2, h * 0.025),
            -0.14,
            0,
            Math.PI * 2
          );
          ctx.fill();
        } else if (blink >= 147) {
          blinkingAt = now + 2350 + Math.random() * 3500;
        }
        ctx.restore();
      }

      if (animate && !document.hidden) {
        rafId = requestAnimationFrame(draw);
      }
    };

    const wake = () => {
      if (document.hidden) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        return;
      }
      if (!rafId) rafId = requestAnimationFrame(draw);
    };

    const onVisibility = () => wake();
    const onMotionChange = () => wake();
    document.addEventListener("visibilitychange", onVisibility);
    motionQuery.addEventListener("change", onMotionChange);
    wake();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibility);
      motionQuery.removeEventListener("change", onMotionChange);
    };
  }, [species, atlasTick]);

  function onPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (!fabRef.current) return;
    const rect = fabRef.current.getBoundingClientRect();
    dragState.current = {
      dragging: true,
      moved: false,
      direction: dragState.current.direction,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: rect.left,
      startTop: rect.top,
    };
    btnRef.current?.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const state = dragState.current;
    if (!state.dragging || !fabRef.current) return;
    const dx = e.clientX - state.startX;
    const dy = e.clientY - state.startY;
    if (!state.moved && Math.hypot(dx, dy) < 6) return;
    if (!state.moved) {
      state.moved = true;
      setDraggingUi(true);
    }
    if (Math.abs(dx) > 2) state.direction = dx < 0 ? -1 : 1;
    const safe = safeBounds(fabRef.current);
    const newLeft = clamp(state.startLeft + dx, safe.minLeft, safe.maxLeft);
    const newTop = clamp(state.startTop + dy, safe.minTop, safe.maxTop);
    setPos({ left: newLeft, top: newTop });
  }

  function endDrag() {
    const state = dragState.current;
    if (!state.dragging) return;
    state.dragging = false;
    setDraggingUi(false);
    if (state.moved && fabRef.current) {
      suppressClickUntilRef.current = performance.now() + 300;
      reactionAtRef.current = performance.now() - 480;
      const rect = fabRef.current.getBoundingClientRect();
      const maxLeft = Math.max(6, window.innerWidth - fabRef.current.offsetWidth - 6);
      const maxTop = Math.max(6, window.innerHeight - fabRef.current.offsetHeight - 6);
      const ratio = { x: clamp(rect.left / maxLeft, 0, 1), y: clamp((rect.top - 6) / Math.max(1, maxTop - 6), 0, 1) };
      posRatioRef.current = ratio;
      try {
        window.localStorage.setItem(POSITION_KEY, JSON.stringify(ratio));
      } catch {
        /* ignore */
      }
    }
    state.moved = false;
  }

  function onButtonClick(e: React.MouseEvent) {
    if (e.detail && performance.now() < suppressClickUntilRef.current) return;
    e.stopPropagation();
    reactionAtRef.current = performance.now();
    if (!open) computePanelPos();
    setOpen((o) => !o);
  }

  function onSpeciesChange(next: AssistantSpecies) {
    setSpecies(next);
    reactionAtRef.current = performance.now();
    try {
      window.localStorage.setItem(SPECIES_KEY, next);
    } catch {
      /* ignore */
    }
  }

  function onSizeChange(next: number) {
    const clamped = clamp(Math.round(next / 10) * 10, 60, 160);
    setSize(clamped);
    try {
      window.localStorage.setItem(SIZE_KEY, String(clamped));
    } catch {
      /* ignore */
    }
  }

  function onResetCompanion() {
    setSpecies("squirrel");
    setSize(100);
    posRatioRef.current = null;
    setPos(null);
    reactionAtRef.current = performance.now();
    try {
      window.localStorage.removeItem(SPECIES_KEY);
      window.localStorage.removeItem(SIZE_KEY);
      window.localStorage.removeItem(POSITION_KEY);
    } catch {
      /* ignore */
    }
    requestAnimationFrame(() => computePanelPos());
  }

  async function sendChat() {
    const text = input.trim();
    if (!user || !text || thinking) return;
    const history = messages
      .filter((m) => !m.isError && !m.key)
      .map((m) => ({ from: m.from, text: m.text, sig: m.sig, ts: m.ts }));
    setMessages((m) => [...m, { id: Date.now(), from: "user", text }]);
    setInput("");
    setThinking(true);
    try {
      const reply = await aiProvider.reply(text, lang, history, chatId);
      setMessages((m) => [
        ...m,
        {
          id: Date.now() + 1,
          from: "ai",
          text: reply.text,
          sources: reply.sources,
          escalateQuestion: reply.escalate ? text : undefined,
          offTopic: !!reply.offTopic,
          sig: reply.sig,
          ts: reply.ts,
        },
      ]);
    } catch (err) {
      setMessages((m) => [
        ...m,
        {
          id: Date.now() + 1,
          from: "ai",
          text: err instanceof Error ? friendlyError(t, err.message) : t("ai.error"),
          isError: true,
        },
      ]);
    } finally {
      setThinking(false);
    }
  }

  // Posts the question to the Experience Board under the member's own
  // account. Verified members and Answerers are told by the database; the
  // asker gets a notification for every answer.
  async function postQuestion(msgId: number, question: string) {
    if (!user) {
      openSignInModal();
      return;
    }
    const supabase = createClient();
    const { data, error } = await supabase
      .from("experience_posts")
      .insert({ author_id: user.id, category: "question", body: question })
      .select("id")
      .single();
    setMessages((all) => [
      ...all.map((m) => (m.id === msgId ? { ...m, escalateQuestion: undefined } : m)),
      {
        id: Date.now(),
        from: "ai" as const,
        text: error ? friendlyWriteMessage(t, error, { writer: user ?? undefined }) : t("ai.posted"),
        isError: !!error,
        postHref: data ? `/experience/${data.id}` : undefined,
      },
    ]);
  }

  const effectiveScale = effectiveScaleFor(size, viewportWidth);
  const fabStyle: React.CSSProperties & { "--assistant-scale": string } = {
    "--assistant-scale": String(effectiveScale),
    ...(pos ? { left: pos.left, top: pos.top, right: "auto", bottom: "auto" } : {}),
  };

  return (
    <div
      className={`ai-fab-fixed${pos ? "" : " ai-fab-default"}${open ? " is-open" : ""}`}
      ref={fabRef}
      style={fabStyle}
      data-species={species}
      data-animation={animState}
      data-dragging={draggingUi ? "" : undefined}
    >
      <button
        id="ai-fab-btn"
        type="button"
        className="assistant-toggle"
        ref={btnRef}
        aria-label={t("ai.title")}
        aria-expanded={open}
        aria-controls="ai-chat-panel"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={onButtonClick}
      >
        <canvas
          id="companion-art"
          ref={canvasRef}
          width={240}
          height={200}
          aria-hidden="true"
          hidden={species === "classic"}
        />
        <span className="assistant-classic" aria-hidden="true" hidden={species !== "classic"}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M12 2a5 5 0 0 0-5 5v2a5 5 0 0 0 10 0V7a5 5 0 0 0-5-5Z" />
            <path d="M8 14v1a4 4 0 0 0 8 0v-1M12 19v3" />
          </svg>
        </span>
        <span className="assistant-name" aria-hidden="true">
          {t("ai.badge")}
        </span>
      </button>

      <div
        id="ai-chat-panel"
        className={`chat-panel${open ? " open" : ""}`}
        ref={panelRef}
        style={panelPos}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="chat-header">
          <span>{t("ai.title")}</span>
          <div className="chat-header-actions">
            <button
              id="assistant-settings-btn"
              type="button"
              className={settingsOpen ? "is-active" : undefined}
              aria-label={t("ai.settings")}
              aria-expanded={settingsOpen}
              aria-controls="assistant-settings-drawer"
              title={t("ai.settings")}
              onClick={() => setSettingsOpen((v) => !v)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
            <button type="button" aria-label={t("ai.close")} onClick={() => { setOpen(false); btnRef.current?.focus(); }}>
              ×
            </button>
          </div>
        </div>

        {settingsOpen && (
          <div id="assistant-settings-drawer" className="assistant-companion-bar">
            <div className="assistant-companion-row">
              <label htmlFor="assistant-species">{t("ai.companion")}</label>
              <select
                id="assistant-species"
                value={species}
                onChange={(e) => {
                  if (isAssistantSpecies(e.target.value)) onSpeciesChange(e.target.value);
                }}
              >
                {SPECIES_LIST.map((s) => (
                  <option key={s.id} value={s.id}>
                    {t(s.labelKey)}
                  </option>
                ))}
              </select>
            </div>
            <div className="assistant-size-control">
              <label htmlFor="assistant-size">{t("ai.size")}</label>
              <output id="assistant-size-value" htmlFor="assistant-size" aria-hidden="true">
                {size}%
              </output>
              <input
                id="assistant-size"
                type="range"
                min={60}
                max={160}
                step={10}
                value={size}
                aria-valuetext={`${size}%`}
                onChange={(e) => onSizeChange(Number(e.target.value))}
              />
            </div>
            <div className="assistant-settings-footer">
              <p className="assistant-tip">{t("ai.dragTip")}</p>
              <button
                id="assistant-reset"
                type="button"
                className="btn small"
                onClick={onResetCompanion}
              >
                {t("ai.resetDefault")}
              </button>
            </div>
          </div>
        )}

        {!hydrated ? (
          <div className="chat-messages" />
        ) : !user ? (
          <div className="chat-messages">
            <p className="muted" style={{ margin: "4px 4px 10px" }}>
              {t("ai.signInPrompt")}
            </p>
            <div className="row" style={{ gap: 8, padding: "0 4px 4px", flexWrap: "wrap" }}>
              <Button variant="primary" size="small" onClick={() => openSignInModal()}>
                {t("ai.signIn")}
              </Button>
              <Link href="/signup" className="btn small">
                {t("ai.createAccount")}
              </Link>
            </div>
          </div>
        ) : (
          <>
            <div className="chat-messages">
              {messages.map((m) => (
                <div key={m.id} className={`chat-msg ${m.from}`}>
                  {m.key ? t(m.key) : m.text}
                  {m.sources && m.sources.length > 0 && (
                    <div className="tiny" style={{ marginTop: 6 }}>
                      {t("ai.from")}{" "}
                      {m.sources.map((src, i) => (
                        <span key={i}>
                          {i > 0 && ", "}
                          {src.href ? (
                            <Link href={src.href} style={{ color: "var(--accent-link)" }}>
                              {src.title}
                            </Link>
                          ) : (
                            src.title
                          )}
                        </span>
                      ))}
                    </div>
                  )}
                  {m.offTopic && (
                    <div className="tiny" style={{ marginTop: 6 }}>
                      {otherAisFor(lang).map((a, i) => (
                        <span key={a.url}>
                          {i > 0 && " · "}
                          <a href={a.url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent-link)" }}>
                            {a.name}
                          </a>
                        </span>
                      ))}
                    </div>
                  )}
                  {m.escalateQuestion && (
                    <button
                      type="button"
                      className="btn small"
                      style={{ marginTop: 8 }}
                      onClick={() => postQuestion(m.id, m.escalateQuestion!)}
                    >
                      {t("ai.postYes")}
                    </button>
                  )}
                  {m.postHref && (
                    <div className="tiny" style={{ marginTop: 6 }}>
                      <Link href={m.postHref} style={{ color: "var(--accent-link)" }}>
                        {t("ai.seeQuestion")}
                      </Link>
                    </div>
                  )}
                </div>
              ))}
              {thinking && <div className="chat-msg ai">{t("ai.thinking")}</div>}
            </div>
            <div className="chat-input-row">
              <input
                placeholder={t("ai.placeholder")}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && sendChat()}
              />
              <button type="button" className="btn primary small" onClick={sendChat} disabled={!user}>
                {t("ai.send")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
