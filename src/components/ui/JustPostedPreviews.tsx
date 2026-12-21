"use client";

import { useEffect, useSyncExternalStore } from "react";
import { forgetJustPostedPreviews, readJustPostedPreviews } from "@/lib/media-handoff";

const subscribe = () => () => {};

/**
 * Shows the author their own just-posted pictures while the virus check is still
 * running (pending = true and no checked picture yet). Once the checked pictures
 * arrive (ScanWatcher refreshes the page), this shows nothing and forgets the copies.
 */
export function JustPostedPreviews({ postId, pending, hasMedia }: { postId: string; pending: boolean; hasMedia: boolean }) {
  // Read the browser-only copies without a hydration mismatch (server snapshot is empty).
  const stored = useSyncExternalStore(subscribe, () => JSON.stringify(readJustPostedPreviews(postId)), () => "[]");
  const done = hasMedia || !pending;

  useEffect(() => {
    if (done) forgetJustPostedPreviews(postId);
  }, [postId, done]);

  if (done) return null;
  const items = JSON.parse(stored) as { url: string; placement: string }[];
  if (items.length === 0) return null;
  const floated = items.filter((m) => m.placement === "left" || m.placement === "right");
  const centered = items.filter((m) => m.placement !== "left" && m.placement !== "right");
  return (
    <div className="just-posted-previews" aria-busy="true">
      {floated.map((m, i) => (
        <figure key={i} className={m.placement === "left" ? "media-item-left" : "media-item-right"}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={m.url} alt="" />
        </figure>
      ))}
      {centered.length > 0 && (
        <div style={{ clear: "both", marginTop: 10 }}>
          {centered.map((m, i) => (
            <figure key={i} className="media-item-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={m.url} alt="" />
            </figure>
          ))}
        </div>
      )}
    </div>
  );
}
