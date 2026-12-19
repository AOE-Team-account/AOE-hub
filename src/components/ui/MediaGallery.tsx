"use client";

import { useState, type ReactNode } from "react";
import type { MediaPlacement, MediaRef } from "@/lib/media";

/** Legacy standalone gallery for videos or center-only media. */
export function MediaGallery({ media }: { media: MediaRef[] }) {
  if (media.length === 0) return null;
  return (
    <div className="row wrap" style={{ gap: 10, marginBottom: 12 }}>
      {media.map((m) => <MediaItem key={m.id} media={m} />)}
    </div>
  );
}

/**
 * Word/Pages-style media + body flow container:
 * - Left/Right placed images float cleanly so body text wraps beside them on desktop
 *   and stack neatly above on narrow phones.
 * - Center images and videos appear cleanly below/inline without breaking layout.
 * - `flow-root` ensures floated images never spill into comments or footers.
 */
export function MediaFlowContent({
  media,
  children,
}: {
  media?: MediaRef[];
  children: ReactNode;
}) {
  const list = media ?? [];
  const floated = list.filter((m) => m.kind === "image" && (m.placement === "left" || m.placement === "right"));
  const centered = list.filter((m) => m.kind === "image" && (!m.placement || m.placement === "center"));
  const videos = list.filter((m) => m.kind === "video");

  return (
    <div className="media-flow-body">
      {floated.map((m) => (
        <MediaImage key={m.id} id={m.id} placement={m.placement ?? "center"} />
      ))}
      {children}
      {centered.length > 0 && (
        <div style={{ clear: "both", marginTop: 10 }}>
          {centered.map((m) => (
            <MediaImage key={m.id} id={m.id} placement="center" />
          ))}
        </div>
      )}
      {videos.length > 0 && (
        <div className="row wrap" style={{ clear: "both", gap: 10, marginTop: 12 }}>
          {videos.map((m) => (
            <MediaItem key={m.id} media={m} />
          ))}
        </div>
      )}
    </div>
  );
}

function MediaImage({ id, placement }: { id: string; placement: MediaPlacement }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  const cls = placement === "left" ? "media-item-left" : placement === "right" ? "media-item-right" : "media-item-center";
  return (
    <figure className={cls}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={"/api/media/" + id} alt="" loading="lazy" onError={() => setBroken(true)} />
    </figure>
  );
}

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
