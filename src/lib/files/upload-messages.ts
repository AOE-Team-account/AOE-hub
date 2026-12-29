import type { UiKey } from "@/lib/i18n/strings";
import { isArchiveFile, isBlockedFileName } from "@/lib/upload-rules";

/** Friendly words for the answers of /api/upload/init, replace and complete. */
export const UPLOAD_CODE_KEYS: Record<string, UiKey> = {
  "link-only": "upload.linkOnly",
  archive: "upload.archiveRefused",
  "too-big": "upload.tooBigLink",
  "too-big-media": "upload.tooBigMedia",
  "too-big-document": "upload.tooBigDocument",
  "storage-full": "upload.storageFull",
  unavailable: "upload.unavailable",
  "curriculum-locked": "upload.curriculumLocked",
  "link-unsafe-host": "upload.linkUnsafeHost",
  "link-lookalike": "upload.linkLookalike",
  "link-not-found": "upload.linkNotFound",
  "link-under-review": "upload.linkUnderReview",
  "site-too-new": "upload.siteTooNew",
  "site-limit": "upload.siteLimit",
  "site-not-allowed": "upload.siteNotAllowed",
  "link-shortener": "error.shortenerBlocked",
  "link-redirector": "error.redirectorBlocked",
};

export function uploadCodeKey(code: unknown): UiKey | null {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(UPLOAD_CODE_KEYS, code) ? UPLOAD_CODE_KEYS[code] : null;
}

/** Early check in the browser; the server checks everything again. */
export function pickedFileProblem(file: { name: string; size: number; type: string }, maxBytes: number, mediaType?: string): { code: string; key: UiKey } | null {
  if (isArchiveFile(file.name, file.type)) return { code: "archive", key: "upload.archiveRefused" };
  if (isBlockedFileName(file.name)) return { code: "blocked-type", key: "upload.blockedType" };
  if (file.size > maxBytes) return { code: "too-big", key: mediaType === "video" || mediaType === "audio" ? "upload.tooBigMedia" : mediaType ? "upload.tooBigDocument" : "upload.tooBigLink" };
  return null;
}
