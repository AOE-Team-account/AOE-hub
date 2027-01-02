import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { hubChat } from "@/lib/ai/server/hub-ai";
import { STATIC_LANGUAGES, isStaticLanguage } from "@/lib/i18n/strings";
import en from "@/lib/i18n/en.json";
import { maxAiLanguages, newLanguageCap, refundBudget, takeBudget, uiFillCap } from "./budget";
import { LANG_PATTERN, englishNameOf } from "./languages";
import { CHUNK, fillMissingStep, normalizeLangCode, readAllPages, uiKeysForAi, validateTranslations, type FillDeps, type FillResult } from "./ui-fill";
import { extractTranslationObject, newTranslationAttempts, type TranslationAttempts, logTranslationFailure, rtlRetryHint, STRICT_JSON_RETRY, translationGlossaryFor, type TranslationFailure } from "./pretranslate-config";
import { hasRtlScriptMix, isTranslationRefusal, sanitizeTranslationError } from "./quality";

// Languages beyond the three written ones. A visitor names a language; the AI
// identifies it, then translates every interface string of the hub into it, a
// few dozen at a time. The result is kept in the database, labelled as
// machine-translated, and reviewed by a person only if the hub later chooses
// to promote it into the written files.

const EN = en as Record<string, string>;
// Wording used only inside the Creator panel is kept in English and Chinese; AI-added languages
// translate everything else (including the Watcher and Deacon panels, and the few
// creator.* keys that others also see: see AI_CREATOR_ALLOWLIST in ui-fill.ts).
const KEYS = uiKeysForAi(EN);

export interface LanguageState {
  code: string;
  englishName: string;
  nativeName: string;
  status: "building" | "ready" | "failed";
  done: number;
  total: number;
}

function parseJson(text: string): unknown {
  return extractTranslationObject(text);
}

function rowToState(r: Record<string, unknown>): LanguageState {
  return {
    code: r.code as string,
    englishName: r.english_name as string,
    nativeName: r.native_name as string,
    status: r.status as LanguageState["status"],
    done: r.done_keys as number,
    total: r.total_keys as number,
  };
}

const READY_LANGUAGES_TTL_MS = 5 * 60 * 1000;
let readyLanguagesCache: { at: number; list: { code: string; label: string }[] } | null = null;

/** Clears the in-memory ready-languages cache after a language finishes building. */
export function invalidateReadyLanguagesCache(): void {
  readyLanguagesCache = null;
}

export async function listReadyLanguages(): Promise<{ code: string; label: string }[]> {
  const now = Date.now();
  if (readyLanguagesCache && now - readyLanguagesCache.at < READY_LANGUAGES_TTL_MS) {
    return readyLanguagesCache.list;
  }
  const { data, error } = await createServiceRoleClient().from("ui_languages").select("code, native_name").eq("status", "ready").order("english_name");
  const list = ((data ?? []) as { code: string; native_name: string }[]).map((r) => ({ code: r.code, label: r.native_name }));
  if (!error) readyLanguagesCache = { at: now, list };
  return list;
}

/** Every row of a per-language table, a page at a time. Stops only on an empty page (not a short one). Throws on a read error. */
async function allRows<T>(table: "ui_strings" | "ui_string_tries", columns: string, lang: string): Promise<T[]> {
  const svc = createServiceRoleClient();
  return readAllPages(async (from, to) => {
    const { data, error } = await svc.from(table).select(columns).eq("lang", lang).order("key").range(from, to);
    if (error) throw new Error("Could not read the interface strings.");
    return (data ?? []) as unknown as T[];
  });
}

export async function getUiStrings(lang: string): Promise<Record<string, string> | null> {
  if (!LANG_PATTERN.test(lang) || isStaticLanguage(lang)) return null;
  const svc = createServiceRoleClient();
  const { data: row } = await svc.from("ui_languages").select("status").eq("code", lang).maybeSingle();
  if (!row || row.status !== "ready") return null;
  const out: Record<string, string> = {};
  try {
    for (const r of await allRows<{ key: string; value: string }>("ui_strings", "key, value", lang)) out[r.key] = r.value;
  } catch {
    return null; // readers see English rather than a half-filled language
  }
  return out;
}

export type AddResult =
  | { ok: true; language: LanguageState; existing: boolean }
  | { ok: false; error: string; code?: string; reason?: AddFailReason };

/** Why adding a language failed, so the page can show it in the reader's own language. */
export type AddFailReason = "name" | "unrecognised" | "busy" | "already" | "limit" | "daily" | "failed";

/** Identify the language a visitor named, and start building it. */
export async function addLanguage(rawName: string): Promise<AddResult> {
  const name = rawName.trim().slice(0, 60);
  if (name.length < 2 || !/\p{L}/u.test(name)) return { ok: false, error: "Please type the name of a language.", reason: "name" };

  const svc = createServiceRoleClient();

  // Ask the AI what language this is. Cheap, and it also catches nonsense.
  type Ident = { valid?: boolean; code?: string; english?: string; native?: string };
  let ident = null as Ident | null;
  try {
    const reply = await hubChat(
      [
        {
          role: "system",
          content: [
            "You identify human languages. The user typed the name of a language, in any language or spelling, possibly misspelled.",
            'Reply with JSON only: {"valid":true,"code":"<shortest standard BCP-47 code, e.g. ja, es, pt-BR, ar>","english":"<name in English>","native":"<name in that language itself>"}',
            'If it is not a real living human language people read, reply {"valid":false}.',
            "For Chinese, use zh-CN for Simplified and zh-TW for Traditional.",
          ].join("\n"),
        },
        { role: "user", content: JSON.stringify({ language: name }) },
      ],
      { maxTokens: 200, temperature: 0 }
    );
    ident = parseJson(reply.text) as Ident | null;
  } catch {
    return { ok: false, error: "The translation service is busy right now. Please try again in a little while.", reason: "busy" };
  }
  if (!ident?.valid || typeof ident.code !== "string" || !LANG_PATTERN.test(ident.code)) {
    return { ok: false, error: "I could not recognise that language. Please check the spelling.", reason: "unrecognised" };
  }
  let code = ident.code;
  // The runtime must also know the code, as a check on the AI's answer.
  try {
    if (new Intl.DisplayNames(["en"], { type: "language" }).of(code) === code) throw new Error("unknown");
  } catch {
    return { ok: false, error: "I could not recognise that language. Please check the spelling.", reason: "unrecognised" };
  }
  // zh-cn, ZH-CN, zh-Hans, zh-HK, en-GB and so on are the built-in languages, never AI ones.
  const normal = normalizeLangCode(code);
  if (!normal) return { ok: false, error: "I could not recognise that language. Please check the spelling.", reason: "unrecognised" };
  code = normal;
  if (isStaticLanguage(code)) return { ok: false, error: "That language is already available.", code, reason: "already" };

  const { data: existing } = await svc.from("ui_languages").select("*").eq("code", code).maybeSingle();
  if (existing) {
    if (existing.status === "failed") {
      await svc.from("ui_languages").update({ status: "building", done_keys: 0 }).eq("code", code);
      return { ok: true, language: { ...rowToState(existing), status: "building", done: 0 }, existing: false };
    }
    return { ok: true, language: rowToState(existing), existing: true };
  }

  const { count } = await svc.from("ui_languages").select("code", { count: "exact", head: true });
  if ((count ?? 0) >= (await maxAiLanguages())) {
    return { ok: false, error: "The hub already has as many extra languages as it can keep for now.", reason: "limit" };
  }
  if (!(await takeBudget("language", 1, await newLanguageCap()))) {
    return { ok: false, error: "Too many new languages have been added today. Please try again tomorrow.", reason: "daily" };
  }

  const row = {
    code,
    english_name: (ident.english || englishNameOf(code)).slice(0, 80),
    native_name: (ident.native || ident.english || code).slice(0, 80),
    status: "building",
    done_keys: 0,
    total_keys: KEYS.length,
  };
  const { error } = await svc.from("ui_languages").insert(row);
  if (error) {
    await refundBudget("language", 1);
    // Lost a race with someone adding the same language: use theirs.
    const { data: again } = await svc.from("ui_languages").select("*").eq("code", code).maybeSingle();
    if (again) return { ok: true, language: rowToState(again), existing: true };
    return { ok: false, error: "Could not add that language. Please try again.", reason: "failed" };
  }
  return { ok: true, language: rowToState({ ...row }), existing: false };
}

/** One AI call translating the given English strings. Throws when the service fails; null for an unusable answer. */
async function requestChunk(code: string, englishName: string, input: Record<string, string>, retry: { mixed: boolean; skipProviders: string[] } | undefined, attempts: TranslationAttempts): Promise<{ output: Record<string, unknown> | null; provider?: string }> {
  let reply: { text: string; provider?: string };
  try {
    reply = await hubChat(
      [
        {
          role: "system",
          content: [
            `You translate the interface text of an education community website from English into ${englishName} (${code}).`,
            "The user message is a JSON object of key to English text. Reply with JSON only: the same keys, each with its translation.",
            "Rules: translate ONLY what is written (never add extra sentences or explanations); keep every {placeholder} exactly as written (do not translate or move the braces' contents); keep <b>...</b>-style tags and their text order sensible; keep brand names (AOE, Alpha Omega, Alpha Omega Education, AOE Hub, AOEhub, AOE Team, Buzzora) with exact spacing and the role names Creator, Watcher, Deacon, Answerer, Verified in English; keep emoji, symbols and the ellipsis; use a warm, plain, respectful tone for parents and families.",
            translationGlossaryFor([code]),
            ...(retry ? [STRICT_JSON_RETRY] : []),
            ...(retry?.mixed ? [rtlRetryHint([code])] : []),
          ].join("\n"),
        },
        { role: "user", content: JSON.stringify(input) },
      ],
      { maxTokens: 6000, temperature: retry ? 0.1 : 0.2, ...(retry?.skipProviders.length ? { skipProviders: retry.skipProviders } : {}), translationAttempts: attempts },
    );
  } catch (err) {
    // An HTTP 200 with no text is an unusable answer (charged), not a down provider.
    if (err instanceof Error && /empty answer/i.test(err.message) && !/refused/i.test(err.message)) return { output: null };
    throw err;
  }
  if (isTranslationRefusal(reply.text)) throw new Error("The provider refused to translate this interface text.");
  const parsed = extractTranslationObject(reply.text);
  if (parsed && (parsed.refusal || parsed.refused === true)) throw new Error("The provider refused to translate this interface text.");
  return { output: parsed && !parsed.error ? parsed : null, provider: reply.provider };
}

async function translateChunk(code: string, englishName: string, input: Record<string, string>): Promise<Record<string, unknown> | null> {
  const attempts = newTranslationAttempts();
  const first = await requestChunk(code, englishName, input, undefined, attempts);
  const original = first.output;
  const retryInput: Record<string, string> = {};
  let mixed = false;
  for (const [key, source] of Object.entries(input)) {
    const value = original?.[key];
    if (!original) retryInput[key] = source;
    else if (typeof value === "string" && hasRtlScriptMix(source, value, code)) {
      retryInput[key] = source;
      mixed = true;
    }
  }
  if (Object.keys(retryInput).length === 0) return original;
  if (attempts.exhausted || attempts.calls >= attempts.maxCalls) return original;
  try {
    const again = await requestChunk(code, englishName, retryInput, {
      mixed,
      skipProviders: first.provider ? [first.provider] : [],
    }, attempts);
    if (!original) return again.output;
    const combined = { ...original };
    for (const key of Object.keys(retryInput)) {
      if (again.output && Object.hasOwn(again.output, key)) combined[key] = again.output[key];
    }
    return combined;
  } catch {
    // Earlier valid translations remain usable; final validation rejects the rest.
    return original;
  }
}

/** Counts one more failed check for each key (a key given up on is left in English). One atomic SQL step. */
async function recordFailures(code: string, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    await createServiceRoleClient().rpc("bump_ui_string_tries", { p_lang: code, p_keys: keys });
  } catch {
    // Not being able to count only means a key may be tried once more later.
  }
}

/** Translates the next block of interface strings. Returns the new state. */
export async function buildStep(code: string): Promise<
  | { ok: true; language: LanguageState; failures?: TranslationFailure[] }
  | { ok: false; error: string; failures?: TranslationFailure[] }
> {
  const svc = createServiceRoleClient();
  const { data: row } = await svc.from("ui_languages").select("*").eq("code", code).maybeSingle();
  if (!row) return { ok: false, error: "Unknown language." };
  if (row.status !== "building") return { ok: true, language: rowToState(row) };

  const start = row.done_keys as number;
  const keys = KEYS.slice(start, start + CHUNK);
  if (keys.length === 0) {
    await svc.from("ui_languages").update({ status: "ready" }).eq("code", code);
    invalidateReadyLanguagesCache();
    return { ok: true, language: { ...rowToState(row), status: "ready" } };
  }

  const input: Record<string, string> = {};
  for (const k of keys) input[k] = EN[k];
  let out: Record<string, unknown> | null = null;
  const report = (list: string[], reason: string, detail: string): TranslationFailure[] =>
    list.map((key) => ({ kind: "ui" as const, key, lang: code, reason, detail }));
  try {
    out = await translateChunk(code, row.english_name as string, input);
  } catch (err) {
    const detail = sanitizeTranslationError(err);
    const reason = /refus|content[_ -]?filter|safety|blocked/i.test(detail) ? "provider-refusal" : "provider-error";
    const failures = report(keys, reason, detail);
    failures.forEach(logTranslationFailure);
    return { ok: false, error: "The translation service is busy right now. It will carry on in a moment.", failures };
  }
  if (!out) {
    const failures = report(keys, "provider-response", "The provider returned an empty or unusable answer.");
    failures.forEach(logTranslationFailure);
    return { ok: false, error: "The translation service gave an unusable answer. It will try again.", failures };
  }

  // Keys that fail the check keep English for now; they are counted and mended later (see fillMissing).
  const { good, bad, failures: rejected } = validateTranslations(EN, keys, out, code);
  const failures: TranslationFailure[] = bad.map((key) => ({ kind: "ui", key, lang: code, reason: rejected[key].guard, detail: rejected[key].detail }));
  if (good.length) {
    const { error } = await svc.from("ui_strings").upsert(good.map((g) => ({ lang: code, key: g.key, value: g.value })), { onConflict: "lang,key" });
    if (error) {
      failures.push(...report(good.map((g) => g.key), "database", sanitizeTranslationError(error.message)));
      failures.forEach(logTranslationFailure);
      return { ok: false, error: "Could not save the translation. It will try again.", failures };
    }
  }
  failures.forEach(logTranslationFailure);
  await recordFailures(code, bad);
  const done = start + keys.length;
  const status = done >= KEYS.length ? "ready" : "building";
  await svc.from("ui_languages").update({ done_keys: Math.max(done, start), status }).eq("code", code);
  if (status === "ready") invalidateReadyLanguagesCache();
  return { ok: true, language: { ...rowToState(row), done, status }, ...(failures.length ? { failures } : {}) };
}

/** The real database and AI behind the fill-in step. */
function fillDeps(): FillDeps {
  const svc = createServiceRoleClient();
  return {
    async language(code) {
      const { data } = await svc.from("ui_languages").select("english_name, status").eq("code", code).maybeSingle();
      return data ? { englishName: data.english_name as string, status: data.status as string } : null;
    },
    async haveKeys(code) {
      return new Set((await allRows<{ key: string }>("ui_strings", "key", code)).map((r) => r.key));
    },
    async triesFor(code) {
      return new Map((await allRows<{ key: string; tries: number }>("ui_string_tries", "key, tries", code)).map((r) => [r.key, r.tries]));
    },
    translate: translateChunk,
    async save(code, good) {
      const { error } = await svc.from("ui_strings").upsert(good.map((g) => ({ lang: code, key: g.key, value: g.value })), { onConflict: "lang,key" });
      if (error) return false;
      // A stored translation clears its failure count.
      await svc.from("ui_string_tries").delete().eq("lang", code).in("key", good.map((g) => g.key));
      return true;
    },
    recordFailures,
    async resting(code) {
      const { data, error } = await svc.from("ui_fill_rest").select("rest_until").eq("lang", code).maybeSingle();
      // If the rest table cannot be read, fail closed (no AI call) — fillMissingStep treats a throw as paused.
      if (error) throw new Error("Could not read the rest state.");
      const until = data?.rest_until ? Date.parse(data.rest_until as string) : 0;
      return until > Date.now();
    },
    async noteOutcome(code, usable) {
      try {
        await svc.rpc("note_ui_fill_outcome", { p_lang: code, p_usable: usable });
      } catch {
        // Not noted: the daily allowance still limits the cost.
      }
    },
    takeBudget: async () => takeBudget("ui", 1, await uiFillCap()),
    refundBudget: () => refundBudget("ui", 1),
  };
}

/**
 * Mends an AI-added language that is already ready: translates the next block of
 * keys it is missing (new keys added to the hub later, or keys that failed
 * before). Uses the interface allowance (kind "ui") and the same check as the build.
 */
export async function fillMissing(code: string): Promise<FillResult> {
  const result = await fillMissingStep(fillDeps(), code, EN);
  for (const f of result.failures ?? []) logTranslationFailure({ kind: "ui", key: f.key, lang: code, reason: f.reason, detail: f.detail });
  return result;
}

export { STATIC_LANGUAGES };
