import { FRAME_SHADOW } from "@/lib/profile-look";

// A small round picture of the author on board and profile cards (Dec 17, 2026):
// their profile picture, or their initials when they have none. AOEhub posts (Buzzora,
// announcements, video picks) show the AOEhub logo. Only public profile columns are used
// (avatar_path, name), never private ones.
export function AuthorAvatar({
  userId, name, initials, avatarV, frame = "none", logo = false, size = 26,
}: {
  userId?: string;
  name: string;
  initials?: string;
  avatarV?: string;
  frame?: string;
  /** Show the AOEhub logo instead of a member's picture. */
  logo?: boolean;
  size?: number;
}) {
  const common = { width: size, height: size, borderRadius: "50%", flexShrink: 0, boxShadow: FRAME_SHADOW[frame] ?? "none" } as const;
  if (logo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="author-avatar" src="/aoe-logo.png" alt={name} width={size} height={size} style={{ ...common, objectFit: "contain", background: "#fff", display: "block" }} />;
  }
  if (avatarV && userId) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="author-avatar" src={"/api/avatar/" + userId + "?v=" + avatarV} alt={name} width={size} height={size} loading="lazy" style={{ ...common, objectFit: "cover", display: "block" }} />;
  }
  const letters = initials || name.trim().slice(0, 2).toUpperCase() || "?";
  return (
    <span
      className="author-avatar author-avatar-initials"
      role="img"
      aria-label={name}
      style={{
        ...common,
        background: "var(--accent)",
        color: "var(--accent-text)",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontWeight: 600,
        fontFamily: "var(--font-heading)",
        fontSize: Math.max(10, Math.round(size * 0.38)),
        lineHeight: 1,
      }}
    >
      {letters}
    </span>
  );
}
