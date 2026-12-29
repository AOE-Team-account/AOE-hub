// A file post can hold uploaded files, links to other websites, or both.
// When everything in it is a link, the wording should say "link", not "file".

interface AssetLike {
  isLink?: boolean;
  linkUrl?: string;
  label?: string;
}

/** True when the post has at least one link and no uploaded files. */
export function isLinksOnlyPost(assets: readonly AssetLike[] | null | undefined): boolean {
  const list = assets ?? [];
  return list.length > 0 && list.every((a) => a.isLink === true);
}

/** True when every link in a links-only post is a YouTube video. */
export function isYouTubeOnlyPost(assets: readonly AssetLike[] | null | undefined): boolean {
  if (!isLinksOnlyPost(assets)) return false;
  return (assets ?? []).every((a) => isYouTubeUrl(a.linkUrl));
}

const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com"]);

function isYouTubeUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" && YOUTUBE_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}
