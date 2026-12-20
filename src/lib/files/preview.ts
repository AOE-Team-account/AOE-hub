/**
 * File names and MIME types that can be previewed inline as safe text/markdown.
 * Shared between Server Components and Client Components (the server checks again in /api/preview).
 */
export function canPreview(label: string, mime: string): boolean {
  return (
    mime === "text/plain" ||
    mime === "text/markdown" ||
    mime === "application/pdf" ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    /\.(txt|md|docx|pdf)$/i.test(label)
  );
}
