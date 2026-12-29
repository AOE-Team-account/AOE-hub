import "server-only";
import { uploadToR2, getR2DownloadUrl, deleteFromR2 } from "./r2";
import { uploadToB2, getB2DownloadUrl, deleteFromB2 } from "./b2";
import { cdnBaseUrl, cdnPassSecret, isB2Configured, isCdnConfigured } from "./config";
import { buildCdnUrl, isCdnKey, type CdnTier } from "./cdn-pass";
import { ABSOLUTE_MAX_FILE_BYTES, isArchiveFile, isLinkOnly } from "@/lib/upload-rules";

// THE one place that decides where a stored file lives. Upload, replace, scan, re-scan,
// delete and download all ask here.
//
//   AOE's own curriculum (Creator-only switch)  -> Cloudflare R2 main bucket
//   Every other shared file up to 512 MB        -> private Backblaze B2 bucket
//   Preview pictures/videos, avatars, rings     -> Cloudflare R2 main bucket
//   Over 512 MB, archives, games/apps/code/skills -> refused (share a link instead)

/** "internet-archive" is only for rows written before Dec 2026; nothing new ever goes there. */
export type StorageBackend = "r2" | "b2" | "internet-archive";
export type LiveBackend = "r2" | "b2";
export type ContentKind = "file" | "preview-image" | "preview-video" | "avatar" | "ring";

export type RefusalCode = "empty" | "link-only" | "archive" | "too-big-media" | "too-big-document";

export type RouteDecision =
  | { ok: true; backend: LiveBackend; tier: CdnTier }
  | { ok: false; code: RefusalCode; message: string; status: number; max?: number };

export const REFUSAL_MESSAGES = {
  empty: "Hmm, that file looks empty. Could you pick another one?",
  linkOnly: "Games, apps, web apps, code and skills live on their own websites. Pop in a link instead and we'll point friends there!",
  archive: "We don't keep zip or other packed-up files here. Could you put it on a place like Google Drive or GitHub and share the link instead?",
  tooBig: "Whoa, that file is a little too big for us! Could you put it on YouTube, Google Drive or another site and share the link instead?",
  storageFull: "Our shelves are full right now, sorry! You can still share this with a link, or try again a bit later.",
  unavailable: "File uploads are taking a little nap right now. Sharing a link still works!",
} as const;

/** Prescribed app side-content stays on R2 exactly as before; its own size limits live with it. */
export const SIDE_CONTENT_BACKEND: LiveBackend = "r2";

export interface RouteInput {
  sizeBytes: number;
  kind?: ContentKind;
  mediaType?: string | null;
  section?: string | null;
  fileName?: string | null;
  mimeType?: string | null;
  aoeCurriculum?: boolean | null;
  maxBytes?: number | null;
}

export function cacheTierFor(aoeCurriculum?: boolean | null): CdnTier {
  return aoeCurriculum ? "curriculum" : "normal";
}

export function routeFile(input: RouteInput): RouteDecision {
  const kind = input.kind ?? "file";
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) return { ok: false, code: "empty", message: REFUSAL_MESSAGES.empty, status: 400 };
  if (kind !== "file") return { ok: true, backend: SIDE_CONTENT_BACKEND, tier: "normal" };
  if (isLinkOnly(input.mediaType, input.section)) return { ok: false, code: "link-only", message: REFUSAL_MESSAGES.linkOnly, status: 400 };
  if (input.fileName && isArchiveFile(input.fileName, input.mimeType)) return { ok: false, code: "archive", message: REFUSAL_MESSAGES.archive, status: 400 };
  const max = Math.min(input.maxBytes && input.maxBytes > 0 ? input.maxBytes : ABSOLUTE_MAX_FILE_BYTES, ABSOLUTE_MAX_FILE_BYTES);
  if (input.sizeBytes > max) {
    const media = input.mediaType === "video" || input.mediaType === "audio";
    return { ok: false, code: media ? "too-big-media" : "too-big-document", message: REFUSAL_MESSAGES.tooBig, status: 413, max };
  }
  return input.aoeCurriculum
    ? { ok: true, backend: "r2", tier: cacheTierFor(true) }
    : { ok: true, backend: "b2", tier: cacheTierFor(false) };
}

export function chooseStorageBackend(input: RouteInput): LiveBackend {
  const d = routeFile(input);
  if (!d.ok) throw new Error(d.message);
  return d.backend;
}

/** What was recorded for a stored file, read where it really is (old R2 files stay on R2). */
export function storedBackend(value: string | null | undefined): StorageBackend | null {
  return value === "r2" || value === "b2" || value === "internet-archive" ? value : null;
}

export function isLiveBackend(value: string | null | undefined): value is LiveBackend {
  return value === "r2" || value === "b2";
}

export function backendReady(backend: LiveBackend): boolean {
  return backend === "r2" || isB2Configured;
}

/** The name the scanner uses for reading a stored file. */
export function scannerSourceFor(backend: string | null | undefined): "main" | "b2" | null {
  if (backend === "r2") return "main";
  if (backend === "b2") return "b2";
  return null;
}

export async function uploadFile(backend: StorageBackend, key: string, body: Buffer, contentType: string): Promise<void> {
  if (backend === "r2") await uploadToR2(key, body, contentType);
  else if (backend === "b2") await uploadToB2(key, body, contentType);
  else throw new Error("That storage place is no longer used.");
}

/** A CDN address with a fresh pass, or null while the CDN is not set up. */
export function getCdnUrl(backend: string, key: string, opts: { aoeCurriculum?: boolean | null; fileName?: string; ttlSeconds?: number } = {}): string | null {
  if (!isCdnConfigured || !isLiveBackend(backend) || !isCdnKey(key)) return null;
  return buildCdnUrl(cdnBaseUrl, cdnPassSecret, { backend, key, tier: cacheTierFor(opts.aoeCurriculum), fileName: opts.fileName, ttlSeconds: opts.ttlSeconds });
}

export async function getDownloadUrl(backend: StorageBackend | string, key: string, fileName?: string, opts: { aoeCurriculum?: boolean | null } = {}): Promise<string> {
  const cdn = getCdnUrl(backend, key, { aoeCurriculum: opts.aoeCurriculum, fileName });
  if (cdn) return cdn;
  if (backend === "r2") return getR2DownloadUrl(key, fileName);
  if (backend === "b2") return getB2DownloadUrl(key, fileName);
  // Old rows only: Internet Archive copies were always public.
  if (backend === "internet-archive") return `https://archive.org/download/aoehub-files/${encodeURIComponent(key)}`;
  throw new Error("Unknown storage place.");
}

/** Deletes a stored file wherever it lives. Throws when it could not, so clean-up can retry. */
export async function deleteFile(backend: StorageBackend | string, key: string): Promise<void> {
  if (backend === "r2") await deleteFromR2(key);
  else if (backend === "b2") await deleteFromB2(key);
  else if (backend === "internet-archive") console.warn("An old Internet Archive copy was left in place; that storage is retired.");
  else throw new Error("Unknown storage place.");
}

/** Same as deleteFile, for tidy-up after a replacement: never fails the request. */
export async function deleteFileQuietly(backend: string | null | undefined, key: string | null | undefined): Promise<void> {
  if (!backend || !key) return;
  await deleteFile(backend, key).catch((err) => console.error(`Could not delete a stored ${backend} file:`, err instanceof Error ? err.message : err));
}
