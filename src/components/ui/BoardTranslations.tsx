"use client";

import { createContext, useContext } from "react";
import { Translated } from "@/components/ui/Translated";
import type { ContentResult } from "@/lib/i18n/content-client";

type Cached = Record<string, { text: string | null; source?: string | null; status?: string }>;
const Ctx = createContext<{ lang: string; cached: Cached } | null>(null);

/** Cached translations loaded on the server, so board cards show them at once. */
export function BoardTranslations({ lang, cached, children }: { lang: string; cached: Cached; children: React.ReactNode }) {
  return <Ctx.Provider value={{ lang, cached }}>{children}</Ctx.Provider>;
}

export function useBoardTranslation(type: string, id: string, field: string): { result?: ContentResult; lang?: string } {
  const ctx = useContext(Ctx);
  if (!ctx) return {};
  const hit = ctx.cached[`${type}:${id}:${field}`];
  if (!hit) return {};
  return {
    lang: ctx.lang,
    result: { text: hit.text ?? null, source: hit.source ?? null, status: (hit.status as ContentResult["status"]) ?? "same" },
  };
}

/** A Translated text that starts from the board's cached translation, if there is one. */
export function BoardTranslated(props: React.ComponentProps<typeof Translated>) {
  const seed = useBoardTranslation(props.type, props.id, props.field);
  return <Translated {...props} initialResult={props.initialResult ?? seed.result} initialLang={props.initialLang ?? seed.lang} />;
}
