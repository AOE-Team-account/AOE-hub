"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { aiProvider, type AISource } from "@/lib/ai";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { friendlyError, friendlyWriteMessage } from "@/lib/i18n/friendly-error";
import { createClient } from "@/lib/supabase/client";
import type { UiKey } from "@/lib/i18n/strings";
import { otherAisFor } from "@/lib/ai/other-ais";
import { Button } from "@/components/ui/Button";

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

const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val));

export function AiFab() {
  const { lang, t } = useLanguage();
  const { user, hydrated, openSignInModal } = useAuth();
  const fabRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [panelPos, setPanelPos] = useState<{ left?: string; right?: string; top?: string; bottom?: string }>({
    top: "54px",
    right: "0",
  });
  const [open, setOpen] = useState(false);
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

  const dragState = useRef({ dragging: false, moved: false, startX: 0, startY: 0, startLeft: 0, startTop: 0 });

  function onPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    const rect = fabRef.current!.getBoundingClientRect();
    dragState.current = { dragging: true, moved: false, startX: e.clientX, startY: e.clientY, startLeft: rect.left, startTop: rect.top };
    setPos({ left: rect.left, top: rect.top });
    btnRef.current?.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const state = dragState.current;
    if (!state.dragging) return;
    const dx = e.clientX - state.startX;
    const dy = e.clientY - state.startY;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) state.moved = true;
    if (!state.moved || !fabRef.current) return;
    const newLeft = clamp(state.startLeft + dx, 4, window.innerWidth - fabRef.current.offsetWidth - 4);
    const newTop = clamp(state.startTop + dy, 4, window.innerHeight - fabRef.current.offsetHeight - 4);
    setPos({ left: newLeft, top: newTop });
  }

  function endDrag() {
    dragState.current.dragging = false;
  }

  function onButtonClick(e: React.MouseEvent) {
    if (dragState.current.moved) {
      dragState.current.moved = false;
      return;
    }
    e.stopPropagation();

    if (!open && fabRef.current) {
      const rect = fabRef.current.getBoundingClientRect();
      const panelWidth = Math.min(320, window.innerWidth - 28);
      const panelHeightEstimate = 380;
      const next: typeof panelPos = {};

      if (rect.right - panelWidth < 4) {
        next.left = "0";
        next.right = "auto";
      } else {
        next.right = "0";
        next.left = "auto";
      }

      const spaceBelow = window.innerHeight - rect.bottom;
      if (spaceBelow < panelHeightEstimate && rect.top > panelHeightEstimate) {
        next.top = "auto";
        next.bottom = `${(fabRef.current.offsetHeight || 46) + 8}px`;
      } else {
        next.bottom = "auto";
        next.top = "54px";
      }
      setPanelPos(next);
    }
    setOpen((o) => !o);
  }

  async function sendChat() {
    const text = input.trim();
    if (!user || !text || thinking) return;
    const history = messages.filter((m) => !m.isError && !m.key).map((m) => ({ from: m.from, text: m.text, sig: m.sig, ts: m.ts }));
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
        { id: Date.now() + 1, from: "ai", text: err instanceof Error ? friendlyError(t, err.message) : t("ai.error"), isError: true },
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
        text: error
          ? friendlyWriteMessage(t, error, { writer: user ?? undefined })
          : t("ai.posted"),
        isError: !!error,
        postHref: data ? `/experience/${data.id}` : undefined,
      },
    ]);
  }

  const fabStyle: React.CSSProperties = pos
    ? { left: pos.left, top: pos.top, right: "auto" }
    : {};

  return (
    <div className={pos ? "ai-fab-fixed" : "ai-fab-fixed ai-fab-default"} ref={fabRef} style={fabStyle}>
      <button
        id="ai-fab-btn"
        ref={btnRef}
        aria-label={t("ai.title")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={onButtonClick}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M12 2a5 5 0 0 0-5 5v2a5 5 0 0 0 10 0V7a5 5 0 0 0-5-5Z" />
          <path d="M8 14v1a4 4 0 0 0 8 0v-1M12 19v3" />
        </svg>
      </button>

      <div
        className={`chat-panel${open ? " open" : ""}`}
        ref={panelRef}
        style={panelPos}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="chat-header">
          <span>{t("ai.title")}</span>
          <button aria-label={t("ai.close")} onClick={() => setOpen(false)}>
            ×
          </button>
        </div>
        {!hydrated ? (
          <div className="chat-messages" />
        ) : !user ? (
          <div className="chat-messages">
            <p className="muted" style={{ margin: "12px 12px 10px" }}>{t("ai.signInPrompt")}</p>
            <div className="row" style={{ gap: 8, padding: "0 12px 12px", flexWrap: "wrap" }}>
              <Button variant="primary" size="small" onClick={() => openSignInModal()}>{t("ai.signIn")}</Button>
              <Link href="/signup" className="btn small">{t("ai.createAccount")}</Link>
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
                      {src.href ? <Link href={src.href} style={{ color: "var(--accent-link)" }}>{src.title}</Link> : src.title}
                    </span>
                  ))}
                </div>
              )}
              {m.offTopic && (
                <div className="tiny" style={{ marginTop: 6 }}>
                  {otherAisFor(lang).map((a, i) => (
                    <span key={a.url}>
                      {i > 0 && " · "}
                      <a href={a.url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent-link)" }}>{a.name}</a>
                    </span>
                  ))}
                </div>
              )}
              {m.escalateQuestion && (
                <button className="btn small" style={{ marginTop: 8 }} onClick={() => postQuestion(m.id, m.escalateQuestion!)}>
                  {t("ai.postYes")}
                </button>
              )}
              {m.postHref && (
                <div className="tiny" style={{ marginTop: 6 }}>
                  <Link href={m.postHref} style={{ color: "var(--accent-link)" }}>{t("ai.seeQuestion")}</Link>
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
          <button className="btn primary small" onClick={sendChat} disabled={!user}>
            {t("ai.send")}
          </button>
        </div>
          </>
        )}
      </div>
    </div>
  );
}
