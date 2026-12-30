"use client";

import { useEffect, useRef, useState } from "react";

// A member's profile picture, with their initials showing underneath until the
// picture has loaded (and instead of it if it cannot load), so the circle is
// never blank while the picture is on its way.
export function AvatarPicture({
  src, alt, size, initials, imgClassName, loading,
}: {
  src: string;
  alt: string;
  size: number;
  initials: string;
  imgClassName?: string;
  loading?: "lazy" | "eager";
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLImageElement>(null);

  // A picture already in the browser cache can finish before React starts listening.
  useEffect(() => {
    const img = ref.current;
    if (img && img.complete) {
      if (img.naturalWidth > 0) setLoaded(true);
      else setFailed(true);
    }
  }, [src]);

  return (
    <span style={{ position: "relative", display: "inline-block", width: size, height: size, borderRadius: "50%", overflow: "hidden", flexShrink: 0 }}>
      {(!loaded || failed) && (
        <span
          className="author-avatar author-avatar-initials avatar-inner-initials"
          role="img"
          aria-label={alt}
          style={{ position: "absolute", inset: 0, width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)) }}
        >
          {initials}
        </span>
      )}
      {!failed && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={ref}
          className={imgClassName}
          src={src}
          alt={alt}
          width={size}
          height={size}
          loading={loading}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          style={{ position: "absolute", inset: 0, width: size, height: size, objectFit: "cover", opacity: loaded ? 1 : 0 }}
        />
      )}
    </span>
  );
}
