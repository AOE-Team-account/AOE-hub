"use client";

// Mounted pinned cards register here so their content is loaded before the
// interface changes language.
const loaders = new Set<(lang: string) => Promise<unknown>>();
export const CONTENT_SWITCH_WAIT_MS = 4000;

export function registerLanguageSwitchLoader(loader: (lang: string) => Promise<unknown>): () => void {
  loaders.add(loader);
  return () => { loaders.delete(loader); };
}

export function hasLanguageSwitchLoaders(): boolean {
  return loaders.size > 0;
}

export async function preloadLanguageSwitch(lang: string): Promise<void> {
  const pending = [...loaders].map((load) => {
    try {
      return load(lang).catch(() => undefined);
    } catch {
      return Promise.resolve(undefined);
    }
  });
  if (pending.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all(pending),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, CONTENT_SWITCH_WAIT_MS); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
