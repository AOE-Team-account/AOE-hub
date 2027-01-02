import "server-only";
import type { TranslationAttempts } from "@/lib/translate/pretranslate-config";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { AIProviderError, chatComplete, type ChatMessage } from "./chat-providers";
import { getHubChatTarget, type ChatTarget } from "./config";
import { googleKeys } from "./google-keys";
import { poolKeys, QWEN_BASES } from "./key-pool";

// The hub's own answer-and-translation AI: Gemini first, Groq when Gemini is
// full, and back to Gemini as soon as it has rested. (A member's own key
// bypasses all of this.) Embeddings are separate: they cannot fail over,
// because vectors from different models cannot be mixed.
//
// When a company answers "too many requests" (or its key is refused, or it is
// down) it is marked resting for a while — the length it asked for, or a
// growing default — and skipped until then. The resting state lives in the
// database (ai_provider_state) so it is shared and the Creator panel can show it.

export type HubProviderId = string;

interface HubProvider {
  id: HubProviderId;
  label: string;
  target: ChatTarget;
}

// The base addresses can be overridden (GEMINI_OPENAI_BASE, GROQ_API_BASE) for testing against a stand-in server.
const GEMINI_OPENAI_BASE = process.env.GEMINI_OPENAI_BASE || "https://generativelanguage.googleapis.com/v1beta/openai";
const GROQ_BASE = process.env.GROQ_API_BASE || "https://api.groq.com/openai/v1";
// Model names change often, so they are settings with a sensible default.
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

// First rest period grows with repeated failures: 1 min, 5 min, 30 min, 2 h, 6 h.
const REST_LADDER_SEC = [60, 300, 1800, 7200, 21600];

function groqTarget(apiKey: string): ChatTarget {
  const model = process.env.GROQ_CHAT_MODEL || DEFAULT_GROQ_MODEL;
  // Groq's gpt-oss models "think" before answering and the thinking uses up
  // the token allowance; keep it short so answers are not cut off or slow.
  return {
    kind: "openai-compatible",
    baseUrl: GROQ_BASE,
    apiKey,
    model,
    ...(model.includes("gpt-oss") ? { extraBody: { reasoning_effort: "low" } } : {}),
  };
}

export async function hubProviders(): Promise<HubProvider[]> {
  const out: HubProvider[] = [];
  // Each Google key (ideally each from its own project) is tried in order:
  // those in the settings file first, then the ones added in the Creator panel.
  for (const g of await googleKeys()) {
    const fromFile = /^\d+$/.test(g.id);
    out.push({
      id: g.id === "1" ? "gemini" : `gemini-${g.id}`,
      label: g.id === "1" ? "Gemini" : fromFile ? `Gemini (key ${g.id})` : `Gemini — ${g.label}`,
      target: { kind: "openai-compatible", baseUrl: GEMINI_OPENAI_BASE, apiKey: g.key, model: process.env.GEMINI_CHAT_MODEL || DEFAULT_GEMINI_MODEL },
    });
  }
  const pool = await poolKeys();
  const groqKeys: { id: string; label: string; key: string }[] = [];
  if (process.env.GROQ_API_KEY) groqKeys.push({ id: "groq", label: "Groq", key: process.env.GROQ_API_KEY });
  for (const p of pool.filter((k) => k.provider === "groq")) {
    if (!groqKeys.some((g) => g.key === p.key)) groqKeys.push({ id: `groq-${p.id}`, label: `Groq — ${p.label}`, key: p.key });
  }
  for (const g of groqKeys) out.push({ id: g.id, label: g.label, target: groqTarget(g.key) });
  for (const p of pool.filter((k) => k.provider === "qwen-intl" || k.provider === "qwen-cn")) {
    out.push({
      id: `qwen-${p.id}`,
      label: `Qwen — ${p.label}`,
      target: { kind: "openai-compatible", baseUrl: QWEN_BASES[p.provider as "qwen-intl" | "qwen-cn"], apiKey: p.key, model: process.env.QWEN_CHAT_MODEL || "qwen-plus" },
    });
  }
  if (out.length === 0) {
    // Development only: the local model from AI_* settings.
    out.push({ id: "local", label: "Local model", target: getHubChatTarget() });
  }
  return out;
}

interface StateRow {
  provider: string;
  rested_until: string | null;
  strikes: number;
  last_error: string | null;
  last_ok_at: string | null;
}

async function loadStates(): Promise<Map<string, StateRow>> {
  const { data } = await createServiceRoleClient().from("ai_provider_state").select("provider, rested_until, strikes, last_error, last_ok_at");
  return new Map(((data ?? []) as StateRow[]).map((r) => [r.provider, r]));
}

async function rest(provider: string, prior: StateRow | undefined, err: AIProviderError) {
  const strikes = (prior?.strikes ?? 0) + 1;
  let seconds: number;
  // A short per-minute limit says how long to wait (honour it); a daily limit
  // without a hint gets the growing ladder.
  if (err.status === 429) seconds = err.retryAfterSec ? Math.max(err.retryAfterSec, 5) : REST_LADDER_SEC[Math.min(strikes - 1, REST_LADDER_SEC.length - 1)];
  else if (err.status === 401 || err.status === 403) seconds = 3600;
  else seconds = 30;
  await createServiceRoleClient().from("ai_provider_state").upsert({
    provider,
    rested_until: new Date(Date.now() + seconds * 1000).toISOString(),
    strikes,
    last_error: err.message.slice(0, 200),
    updated_at: new Date().toISOString(),
  });
}

async function markWorking(provider: string, prior: StateRow | undefined) {
  // Healthy and already recorded: no write on every answer. The first success
  // (and the first one after a rest) is recorded so the Creator panel can say "working".
  if (prior && prior.strikes === 0 && !prior.rested_until) return;
  await createServiceRoleClient().from("ai_provider_state").upsert({
    provider,
    rested_until: null,
    strikes: 0,
    last_error: null,
    last_ok_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
}

// A failure that is the provider's fault (limit, key, outage), as opposed to
// the question itself being unanswerable. Those are the ones worth resting for.
function isProviderFailure(err: unknown): err is AIProviderError {
  if (!(err instanceof AIProviderError)) return false;
  if (err.status === undefined) return !/empty answer/i.test(err.message); // network/timeouts
  return err.status === 429 || err.status === 401 || err.status === 403 || err.status >= 500;
}

export async function hubChat(
  messages: ChatMessage[],
  opts: { maxTokens?: number; temperature?: number; skipProviders?: readonly string[]; translationAttempts?: TranslationAttempts } = {}
): Promise<{ text: string; provider: HubProviderId }> {
  const providers = await hubProviders();
  const states = await loadStates();
  const now = Date.now();
  let lastError: AIProviderError | null = null;
  // Other callers may retry every provider; tracked translations never cycle back.
  const attempts = opts.translationAttempts;
  const skip = attempts ? [...new Set([...(opts.skipProviders ?? []), ...attempts.providers])] : (opts.skipProviders ?? []);
  const allSkipped = !attempts && providers.length > 0 && providers.every((p) => skip.includes(p.id));

  for (const p of providers) {
    // Translation retries can ask for a provider that has not answered this text yet.
    if (!allSkipped && skip.includes(p.id)) continue;
    const st = states.get(p.id);
    if (st?.rested_until && new Date(st.rested_until).getTime() > now && providers.length > 1) continue;
    if (attempts) {
      if (attempts.exhausted || attempts.calls >= attempts.maxCalls) {
        attempts.exhausted = true;
        break;
      }
      attempts.calls++;
      attempts.providers.push(p.id);
    }
    try {
      const text = await chatComplete(p.target, messages, opts);
      await markWorking(p.id, st);
      return { text, provider: p.id };
    } catch (err) {
      if (!isProviderFailure(err)) throw err;
      lastError = err;
      await rest(p.id, st, err);
    }
  }
  if (attempts) attempts.exhausted = true;
  throw new AIProviderError(
    lastError?.status === 401 || lastError?.status === 403
      ? "The hub's AI service is not set up correctly right now. Please try again later."
      : "The assistant is very busy right now. Please try again in a little while.",
    429
  );
}

export interface ProviderStatus {
  id: HubProviderId;
  label: string;
  model: string;
  restingUntil: string | null;
  lastError: string | null;
  lastOkAt: string | null;
}

export async function getProviderStatuses(): Promise<ProviderStatus[]> {
  const states = await loadStates();
  const now = Date.now();
  return (await hubProviders()).map((p) => {
    const st = states.get(p.id);
    const resting = st?.rested_until && new Date(st.rested_until).getTime() > now ? st.rested_until : null;
    return { id: p.id, label: p.label, model: p.target.model, restingUntil: resting, lastError: st?.last_error ?? null, lastOkAt: st?.last_ok_at ?? null };
  });
}
