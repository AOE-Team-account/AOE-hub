export function videoTypeFor(name: string, mime: string): "video/mp4" | "video/webm" | null {
  const m = mime.toLowerCase();
  const n = name.toLowerCase();
  if (m === "video/mp4" || /\.(mp4|m4v)$/.test(n)) return "video/mp4";
  if (m === "video/webm" || n.endsWith(".webm")) return "video/webm";
  return null;
}

