"use client";

import { useSyncExternalStore } from "react";

// Browser side of content translation: collects the "please translate this"
// requests of everything on screen into parallel batched calls to /api/translate,
// caches settled answers in memory + sessionStorage for instant back-navigation
// and language switching, and remembers "Show original" toggles per item.

export interface ContentResult {
  text: string | null;
  source: string | null;
  status: "translated" | "same" | "paused" | "error";
}

export interface ContentRequest {
  type: string;
  id: string;
  field: string;
}

// v2 (Dec 20, 2026): ignore answers saved by v1, which could hold bad "same" echoes.
const STORAGE_KEY = "aoe_tr_cache_v2";
const STORAGE_MAX = 400;
const CHUNK_SIZE = 12;

const answers = new Map<string, ContentResult>();
let storageLoaded = false;

function loadStorage() {
  if (storageLoaded || typeof window === "undefined") return;
  storageLoaded = true;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as [string, ContentResult][];
    if (!Array.isArray(parsed)) return;
    for (const [k, v] of parsed) {
      if (typeof k === "string" && v && (v.status === "translated" || v.status === "same")) {
        answers.set(k, v);
      }
    }
  } catch {
    // Ignore storage quota/JSON errors
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSaveStorage() {
  if (typeof window === "undefined" || saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const entries = [...answers.entries()].slice(-STORAGE_MAX);
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // Ignore quota errors
    }
  }, 300);
}

const waiting = new Map<string, ((r: ContentResult) => void)[]>();
let queue: { lang: string; req: ContentRequest; slot: string }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
// Per item (slot), not per language: one paused or failed item no longer holds back the others.
const pausedUntil = new Map<string, number>();

const slotOf = (lang: string, r: ContentRequest, text: string) => `${lang}|${r.type}:${r.id}:${r.field}|${text.length}:${text.slice(0, 24)}`;

export function peek(lang: string, req: ContentRequest, text: string): ContentResult | undefined {
  loadStorage();
  return answers.get(slotOf(lang, req, text));
}

async function fetchChunk(lang: string, chunk: { lang: string; req: ContentRequest; slot: string }[]) {
  let results: Record<string, ContentResult> = {};
  let failed = false;
  try {
    const res = await fetch("/api/translate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lang, items: chunk.map((c) => c.req) }),
    });
    if (res.ok) results = (await res.json()).results ?? {};
    else failed = true;
  } catch {
    failed = true;
  }
  let storedAny = false;
  for (const c of chunk) {
    const key = `${c.req.type}:${c.req.id}:${c.req.field}`;
    const r: ContentResult = results[key] ?? { text: null, source: null, status: failed ? "error" : "error" };
    if (r.status === "paused" || r.status === "error") pausedUntil.set(c.slot, Date.now() + 30_000);
    else pausedUntil.delete(c.slot);
    // Only settled answers are kept; a pause or error is retried on the next visit.
    if (r.status === "translated" || r.status === "same") {
      answers.set(c.slot, r);
      storedAny = true;
    }
    for (const done of waiting.get(c.slot) ?? []) done(r);
    waiting.delete(c.slot);
  }
  if (storedAny) scheduleSaveStorage();
}

async function flush() {
  timer = null;
  const batch = queue;
  queue = [];
  const byLang = new Map<string, typeof batch>();
  for (const q of batch) byLang.set(q.lang, [...(byLang.get(q.lang) ?? []), q]);
  const tasks: Promise<void>[] = [];
  for (const [lang, items] of byLang) {
    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
      tasks.push(fetchChunk(lang, items.slice(i, i + CHUNK_SIZE)));
    }
  }
  await Promise.all(tasks);
}

export function requestTranslation(lang: string, req: ContentRequest, text: string, force = false): Promise<ContentResult> {
  loadStorage();
  const slot = slotOf(lang, req, text);
  const known = answers.get(slot);
  // The reader pressed "Translate": ask again even if an earlier answer was remembered.
  if (known && !force) return Promise.resolve(known);
  if (force) { pausedUntil.delete(slot); answers.delete(slot); }
  if ((pausedUntil.get(slot) ?? 0) > Date.now()) return Promise.resolve({ text: null, source: null, status: "paused" });
  return new Promise((resolve) => {
    const list = waiting.get(slot);
    if (list) { list.push(resolve); return; }
    waiting.set(slot, [resolve]);
    queue.push({ lang, req, slot });
    if (!timer) timer = setTimeout(flush, 25);
  });
}

// ---- "show original" per item, shared by every field of the same item ----
const original = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

export function toggleOriginal(itemKey: string) {
  if (original.has(itemKey)) original.delete(itemKey); else original.add(itemKey);
  listeners.forEach((fn) => fn());
}

export function useShowOriginal(itemKey: string): boolean {
  return useSyncExternalStore(subscribe, () => original.has(itemKey), () => false);
}
