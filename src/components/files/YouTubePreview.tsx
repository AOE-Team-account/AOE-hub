"use client";

import { useState } from "react";
import { youtubeVideoId } from "@/lib/links/youtube";
import { useLanguage } from "@/contexts/LanguageContext";

/** A YouTube link's preview picture with a play sign. Nothing is loaded from YouTube by the browser. */
export function YouTubePreview({ url, href }: { url: string; href?: string }) {
  const { t } = useLanguage();
  const [broken, setBroken] = useState(false);
  const id = youtubeVideoId(url);
  if (!id || broken) return null;
  const picture = (
    <span style={{ position: "relative", display: "block", width: "100%", maxWidth: 420, aspectRatio: "16 / 9", borderRadius: 10, overflow: "hidden", background: "#000" }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/api/youtube-thumb/${id}`}
        alt={t("file.youtubePreview")}
        loading="lazy"
        onError={() => setBroken(true)}
        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
      />
      <span aria-hidden="true" style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: 54, height: 38, borderRadius: 10, background: "rgba(200, 30, 30, 0.9)", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <span style={{ width: 0, height: 0, borderTop: "9px solid transparent", borderBottom: "9px solid transparent", borderLeft: "15px solid #fff", marginLeft: 3 }} />
      </span>
    </span>
  );
  return (
    <div style={{ marginTop: 8 }}>
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer nofollow" aria-label={t("file.youtubePreview")} style={{ display: "block", maxWidth: 420 }}>
          {picture}
        </a>
      ) : (
        picture
      )}
    </div>
  );
}
