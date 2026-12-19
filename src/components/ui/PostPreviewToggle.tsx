"use client";

import { useEffect, useMemo, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { cleanHtml } from "@/lib/html/sanitize";
import type { MediaPlacement, MediaRef, SelectedImage } from "@/lib/media";

/**
 * Simple "Preview" button with Computer (desktop) and Phone (375px) toggle for
 * Experience posts, Buzzora posts, and File descriptions (new & edit forms).
 */
export function PostPreviewToggle({
  title,
  bodyHtml,
  bodyText,
  selectedImages = [],
  existingMedia = [],
}: {
  title?: string;
  bodyHtml?: string;
  bodyText?: string;
  selectedImages?: SelectedImage[];
  existingMedia?: MediaRef[];
}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"desktop" | "phone">("desktop");

  const localUrls = useMemo(
    () => selectedImages.map((img) => ({ url: URL.createObjectURL(img.file), placement: img.placement })),
    [selectedImages]
  );
  useEffect(() => {
    return () => {
      for (const item of localUrls) URL.revokeObjectURL(item.url);
    };
  }, [localUrls]);

  const allImages: { key: string; src: string; placement: MediaPlacement }[] = [
    ...existingMedia
      .filter((m) => m.kind === "image")
      .map((m) => ({ key: "ex-" + m.id, src: "/api/media/" + m.id, placement: m.placement ?? ("center" as MediaPlacement) })),
    ...localUrls.map((u, i) => ({ key: "loc-" + i, src: u.url, placement: u.placement })),
  ];

  const floated = allImages.filter((i) => i.placement === "left" || i.placement === "right");
  const centered = allImages.filter((i) => i.placement === "center");
  const safeHtml = bodyHtml ? cleanHtml(bodyHtml) : "";

  return (
    <div style={{ marginTop: 14 }}>
      <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
        <button
          type="button"
          className={`btn small${open ? " primary" : ""}`}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          {open ? t("preview.hide") : t("preview.open")}
        </button>
        {open && (
          <div className="row" style={{ gap: 6 }} role="group" aria-label={t("preview.modeLabel")}>
            <button
              type="button"
              className={`btn small${mode === "desktop" ? " primary" : ""}`}
              aria-pressed={mode === "desktop"}
              onClick={() => setMode("desktop")}
            >
              {t("preview.desktop")}
            </button>
            <button
              type="button"
              className={`btn small${mode === "phone" ? " primary" : ""}`}
              aria-pressed={mode === "phone"}
              onClick={() => setMode("phone")}
            >
              {t("preview.phone")}
            </button>
          </div>
        )}
      </div>

      {open && (
        <div className="post-preview-box">
          <p className="tiny" style={{ margin: "0 0 8px", opacity: 0.78 }}>
            {mode === "phone" ? t("preview.phoneNote") : t("preview.desktopNote")}
          </p>
          <div className={mode === "phone" ? "post-preview-phone" : "card"} style={mode === "desktop" ? { margin: 0 } : undefined}>
            {title && title.trim() && (
              <p className="title" style={{ margin: "0 0 8px", fontSize: 19, fontWeight: 700 }}>{title}</p>
            )}
            <div className="media-flow-body">
              {floated.map((img) => (
                <figure key={img.key} className={img.placement === "left" ? "media-item-left" : "media-item-right"}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={img.src} alt="" />
                </figure>
              ))}
              {safeHtml ? (
                <div className="rich-body muted" dangerouslySetInnerHTML={{ __html: safeHtml }} />
              ) : bodyText && bodyText.trim() ? (
                <p className="muted" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{bodyText}</p>
              ) : (
                <p className="tiny" style={{ opacity: 0.7 }}>{t("preview.empty")}</p>
              )}
              {centered.length > 0 && (
                <div style={{ clear: "both", marginTop: 10 }}>
                  {centered.map((img) => (
                    <figure key={img.key} className="media-item-center">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={img.src} alt="" />
                    </figure>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
