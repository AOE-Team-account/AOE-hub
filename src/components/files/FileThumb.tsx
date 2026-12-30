"use client";

import { useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import type { FilePost } from "@/lib/types";
import { isLinksOnlyPost, isYouTubeOnlyPost } from "@/lib/files/link-posts";
import { assetTypeName } from "@/lib/files/asset-display";
import { youtubeVideoId } from "@/lib/links/youtube";

// The picture at the top of a file card or file page. A real preview picture is shown;
// if there is none (or it cannot load), a document icon is shown instead, with the file's
// extension for documents such as .txt, so a .txt file never looks like a broken image
// (Dec 18, 2026).
export function FileThumb({ file, large = false }: { file: Pick<FilePost, "media" | "assets" | "mediaType">; large?: boolean }) {
  const { t } = useLanguage();
  const [broken, setBroken] = useState(false);
  const image = file.media?.find((m) => m.kind === "image");
  if (image && !broken) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={"/api/media/" + image.id}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
        style={large ? { maxWidth: "100%", maxHeight: 360 } : { width: "100%", height: "100%", objectFit: "cover" }}
      />
    );
  }
  // A File Board card for a post whose links are all YouTube videos shows the same
  // same-origin preview picture as the post itself (the browser never talks to YouTube).
  const youtubeId = !large && !image && isYouTubeOnlyPost(file.assets)
    ? youtubeVideoId((file.assets ?? []).find((a) => a.linkUrl)?.linkUrl)
    : null;
  if (youtubeId && !broken) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={"/api/youtube-thumb/" + youtubeId}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
        style={{ width: "100%", height: "100%", objectFit: "cover" }}
      />
    );
  }
  // A post that holds only links has no file type: show a friendly link label
  // instead of the end of the web address (e.g. ".COM" from youtube.com).
  const linksOnly = isLinksOnlyPost(file.assets);
  const ext = linksOnly
    ? undefined
    : (file.assets ?? [])
        .filter((a) => !a.isLink)
        .map((a) => assetTypeName(a.label ?? "", a.mimeType))
        .find(Boolean);
  return (
    <>
      <svg width={large ? 30 : 26} height={large ? 30 : 26} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
        <path d="M14 3v5h5" />
        <path d="M9 13h6M9 17h6" />
      </svg>
      {linksOnly ? (isYouTubeOnlyPost(file.assets) ? "YouTube" : t("files.linkLabel")) : ext ? "." + ext : t("files.docLabel")}
    </>
  );
}
