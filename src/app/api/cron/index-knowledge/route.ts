import { NextResponse } from "next/server";
import { runIndexing } from "@/lib/ai/server/indexer";
import { isCronRequest } from "@/lib/server-secrets";

export const runtime = "nodejs";

const TRANSLATION_TIME_CAP_MS = 20_000;

type TranslationReport =
  | { status: "ok"; summary: unknown }
  | { status: "error" | "timeout" };

async function translateOneBatch(): Promise<TranslationReport> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = Date.now() + TRANSLATION_TIME_CAP_MS;
    let stopped = false;
    const shouldStop = () => stopped || Date.now() >= deadline;
    const timeout = new Promise<TranslationReport>((resolve) => {
      timer = setTimeout(() => {
        stopped = true;
        console.error("Cron translation timed out; indexing result kept.");
        resolve({ status: "timeout" });
      }, TRANSLATION_TIME_CAP_MS);
    });
    // The dedicated translate-queue route uses the same batch, defaults and budgets.
    const work = (async () => {
      const { runTranslateQueueBatch } = await import("@/lib/translate/pretranslate");
      if (shouldStop()) throw new Error("Translation deadline reached.");
      const summary = await runTranslateQueueBatch({ maxItems: 3, maxUiChunks: 3, paceMs: 1500, shouldStop });
      return { status: "ok", summary } as const;
    })();
    return await Promise.race([work, timeout]);
  } catch (err) {
    console.error("Cron translation failed; indexing result kept:", err instanceof Error ? err.message : err);
    return { status: "error" };
  } finally {
    clearTimeout(timer);
  }
}

// Keeps the AI's knowledge base current: picks up new/edited/removed posts
// and embeds anything unfinished. Same protection as the scan cron — a
// shared secret in `Authorization: Bearer <CRON_SECRET>`. Called by the
// cPanel timer every 15 minutes, and then runs one bounded translation batch.
export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const indexed = await runIndexing(50_000);
    const translation = await translateOneBatch();
    return NextResponse.json({ ...indexed, translation });
  } catch (err) {
    console.error("Cron indexing failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Indexing failed." }, { status: 500 });
  }
}
