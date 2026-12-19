import { frameRingClass } from "@/lib/profile-look";

// A member's picture, or their initials when they have none, inside their chosen decorative or custom ring.
export function Avatar({
  userId, initials, avatarV, ringV, frame = "none", size = 56,
}: {
  userId: string;
  initials: string;
  avatarV?: string;
  ringV?: string;
  frame?: string;
  size?: number;
}) {
  const hasCustomRing = frame === "custom" && Boolean(ringV) && Boolean(userId);
  const ringCls = frameRingClass(frame);
  const pad = ringCls ? Math.max(3, Math.round(size * 0.08)) : 0;

  const inner = avatarV ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`/api/avatar/${userId}?v=${avatarV}`}
      alt=""
      width={size}
      height={size}
      className="avatar-inner-img"
      style={{ width: size, height: size }}
    />
  ) : (
    <div
      className="avatar-inner-initials"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.34),
      }}
    >
      {initials}
    </div>
  );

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
          className="avatar-custom-ring-overlay"
        />
      )}
    </span>
  );
}
