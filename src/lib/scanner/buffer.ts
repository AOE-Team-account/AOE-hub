import "server-only";
import { randomUUID } from "node:crypto";
import { isScannerConfigured, isStagingConfigured } from "@/lib/storage/config";
import { deleteStaged, putStaged } from "@/lib/storage/staging";
import { scanStagedFile, type ScanOutcome } from "./client";

export type BufferScanResult =
  | { status: "clean" }
  | { status: "skipped" }
  | { status: "flagged"; signature?: string }
  | { status: "error"; code?: string; message?: string };

export interface BufferScanDeps {
  configured?: boolean;
  put?: (key: string, body: Buffer, contentType: string) => Promise<void>;
  del?: (key: string) => Promise<void>;
  scan?: (job: Parameters<typeof scanStagedFile>[0], timeoutMs?: number) => Promise<ScanOutcome>;
}

/**
 * Virus-scan an uploaded image buffer before storing it to R2 or saving DB records.
 * - When the ClamAV scanner & staging bucket are configured (production), every image is
 *   staged, scanned synchronously with finalBackend: "none", and the staged copy is deleted.
 * - Infected buffers return { status: "flagged" } so callers reject them immediately.
 * - Scanner outages return { status: "error" } (fail-closed in production).
 * - In local dev/tests where SCANNER_URL / staging are not configured, returns { status: "skipped" }.
 */
export async function scanImageBuffer(
  buffer: Buffer,
  meta: { name: string; contentType: string; assetId?: string },
  deps?: BufferScanDeps
): Promise<BufferScanResult> {
  const configured = deps?.configured ?? (isScannerConfigured && isStagingConfigured);
  if (!configured) return { status: "skipped" };

  const put = deps?.put ?? putStaged;
  const del = deps?.del ?? deleteStaged;
  const scan = deps?.scan ?? scanStagedFile;

  const assetId = meta.assetId ?? randomUUID();
  const safeExt = meta.name.replace(/[^a-z0-9._-]/gi, "_").slice(-60) || "image.bin";
  const stagingKey = `staging/images/${assetId}/${safeExt}`;

  try {
    await put(stagingKey, buffer, meta.contentType);
    const outcome = await scan(
      {
        assetId,
        stagingKey,
        size: buffer.length,
        contentType: meta.contentType,
        finalBackend: "none",
        name: meta.name,
        allowScripts: false,
      },
      60_000
    );
    if (outcome.status === "clean") return { status: "clean" };
    if (outcome.status === "flagged") return { status: "flagged", signature: outcome.signature };
    return { status: "error", code: outcome.code, message: outcome.message };
  } catch (err) {
    return { status: "error", code: "scan-exception", message: err instanceof Error ? err.message : "Scan failed" };
  } finally {
    await del(stagingKey).catch(() => undefined);
  }
}
