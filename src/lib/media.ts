// Limits for the optional preview pictures and videos (shared by the forms and the server).
export const MEDIA_LIMITS = {
  fileImages: 4,
  fileVideos: 2,
  experienceImages: 4,
  buzzoraImages: 4,
  imageMaxDim: 1200,
  imageMaxOutputBytes: 1024 * 1024, // 1 MB max saved output size
  imageInputBytes: 15 * 1024 * 1024, // accept larger uploads so server can auto-resize/compress under 1 MB
  videoBytes: 50 * 1024 * 1024,
  videoSeconds: 5 * 60, // 3–5 minutes (5 min max)
} as const;

export const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/gif";
export const VIDEO_ACCEPT = "video/mp4,video/webm";

export type MediaPlacement = "center" | "left" | "right";

export function cleanPlacement(v: unknown): MediaPlacement {
  return v === "left" || v === "right" ? v : "center";
}

export interface MediaRef {
  id: string;
  kind: "image" | "video";
  placement?: MediaPlacement;
}

export interface SelectedImage {
  file: File;
  placement: MediaPlacement;
}
