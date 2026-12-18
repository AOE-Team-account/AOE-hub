"use client";

import { useState } from "react";
import type { MediaRef } from "@/lib/media";

/** The preview pictures and videos of a file post. */
export function MediaGallery({ media }: { media: MediaRef[] }) {
  if (media.length === 0) return null;
  return (
    <div className="row wrap" style={{ gap: 10, marginBottom: 12 }}>
      {media.map((m) => <MediaItem key={m.id} media={m} />)}
    </div>
  );
}

// A preview picture that cannot load (for example a missing file) is hidden instead of
// showing the browser's broken-image icon.
function MediaItem({ media: m }: { media: MediaRef }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return m.kind === "image" ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={"/api/media/" + m.id} alt="" loading="lazy" onError={() => setBroken(true)} style={{ maxWidth: "100%", maxHeight: 360, borderRadius: 10, border: "1px solid var(--border)" }} />
  ) : (
    <video src={"/api/media/" + m.id} controls preload="metadata" playsInline onError={() => setBroken(true)} style={{ maxWidth: "100%", maxHeight: 360, borderRadius: 10, background: "#000" }} />
  );
}
