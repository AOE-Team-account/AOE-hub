import { frameRingClass } from "@/lib/profile-look";

// A small round picture of the author on board and profile cards:
// their profile picture (or initials) inside their redesigned or custom ring.
// AOEhub posts (Buzzora AI, announcements, video picks) show the AOEhub logo.
export function AuthorAvatar({
  userId, name, initials, avatarV, ringV, frame = "none", logo = false, size = 26,
}: {
  userId?: string;
  name: string;
  initials?: string;
  avatarV?: string;
  ringV?: string;
  frame?: string;
  /** Show the AOEhub logo instead of a member's picture. */
  logo?: boolean;
  size?: number;
}) {
  if (logo) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        className="author-avatar"
        src="/aoe-logo.png"
        alt={name}
        width={size}
        height={size}
        style={{ width: size, height: size, borderRadius: "50%", flexShrink: 0, objectFit: "contain", background: "#fff", display: "block" }}
      />
    );
  }

  const hasCustomRing = frame === "custom" && Boolean(ringV) && Boolean(userId);
  const ringCls = frameRingClass(frame);
  const pad = ringCls ? Math.max(2, Math.round(size * 0.09)) : 0;
  const letters = initials || name.trim().slice(0, 2).toUpperCase() || "?";

  const inner = avatarV && userId ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="author-avatar avatar-inner-img"
      src={"/api/avatar/" + userId + "?v=" + avatarV}
      alt={name}
      width={size}
      height={size}
      loading="lazy"
      style={{ width: size, height: size }}
    />
  ) : (
    <span
      className="author-avatar author-avatar-initials avatar-inner-initials"
      role="img"
      aria-label={name}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * 0.38)),
      }}
    >
      {letters}
    </span>
  );

  if (!ringCls && !hasCustomRing) return inner;

  return (
    <span
      className={`avatar-ring-wrap${ringCls ? " " + ringCls : ""}${hasCustomRing ? " avatar-ring-custom" : ""}`}
      style={{ width: size + pad * 2, height: size + pad * 2, padding: pad }}
    >
      <span className="avatar-ring-inner" style={{ width: size, height: size }}>
        {inner}
      </span>
      {hasCustomRing && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`/api/avatar-ring/${userId}?v=${ringV}`}
          alt=""
          aria-hidden="true"
          loading="lazy"
          className="avatar-custom-ring-overlay"
        />
      )}
    </span>
  );
}
