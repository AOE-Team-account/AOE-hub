// How the files inside a post are listed: in a sensible order, with the file type shown.

const MIME_EXT: Record<string, string> = {
  "application/x-apkg": "apkg",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "application/epub+zip": "epub",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/json": "json",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

/** Short type name such as "APKG" or "PDF", from the label's ending or else the stored file type. */
export function assetTypeName(label: string, mimeType: string | null | undefined): string | null {
  const fromLabel = label.trim().match(/\.([A-Za-z0-9]{1,8})$/);
  if (fromLabel) return fromLabel[1].toUpperCase();
  const mime = (mimeType ?? "").toLowerCase().split(";")[0].trim();
  if (!mime) return null;
  if (MIME_EXT[mime]) return MIME_EXT[mime].toUpperCase();
  const sub = mime.split("/")[1] ?? "";
  if (/^[a-z0-9]{2,8}$/.test(sub) && sub !== "octet") return sub.toUpperCase();
  return null;
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Natural order: "1", "2", ... "10" (not "1", "10", "2"), and ties keep their upload order. */
export function sortAssetsForDisplay<T extends { label: string; createdAt?: string }>(assets: readonly T[]): T[] {
  return assets
    .map((a, i) => ({ a, i }))
    .sort((x, y) => {
      const byLabel = collator.compare(x.a.label.trim(), y.a.label.trim());
      if (byLabel !== 0) return byLabel;
      const cx = x.a.createdAt ?? "";
      const cy = y.a.createdAt ?? "";
      if (cx !== cy) return cx < cy ? -1 : 1;
      return x.i - y.i;
    })
    .map(({ a }) => a);
}
