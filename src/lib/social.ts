// AOEhub's own accounts, shown on the Contact page. An account appears only
// once its address (or its QR code picture in public/social/) is filled in;
// nothing is shown for an empty one, so there are never placeholder links.
// Order is the display order on the page — WeChat first, never hidden.
export interface SocialAccount {
  id: "wechat" | "instagram" | "facebook" | "youtube" | "x" | "bilibili" | "douyin" | "xiaohongshu";
  name: string;
  /** The account's web address (https only). WeChat has none — it opens a QR dialog. */
  url?: string;
  /** A QR code picture in public/social/, e.g. "/social/wechat-qr-WX63309749.png" (for WeChat and Instagram). */
  qr?: string;
}

export const SOCIAL_ACCOUNTS: SocialAccount[] = [
  { id: "wechat", name: "WeChat", qr: "/social/wechat-qr-WX63309749.png" },
  { id: "instagram", name: "Instagram", url: "https://www.instagram.com/ivanaoe.ai", qr: "/social/instagram-qr-ivanaoe.ai.png" },
  { id: "facebook", name: "Facebook", url: "https://www.facebook.com/people/Ivan-Huang/pfbid02Fk1YTcCEoGKRub2bqCVxD7J5TV1iK6phEwyx36qUtLK566RVhR4ABgVJET3wzgbdl/" },
  { id: "youtube", name: "YouTube", url: "https://www.youtube.com/@AOE-team" },
  { id: "x", name: "X", url: "https://x.com/A_O_E_Team" },
  { id: "bilibili", name: "Bilibili", url: "https://space.bilibili.com/620694089" },
  { id: "douyin", name: "Douyin", url: "https://www.douyin.com/user/MS4wLjABAAAAMOInyZFdF2ZUKgOwjjLG_kQ2hHVGwMHUNNjgolPKs-U" },
  { id: "xiaohongshu", name: "Xiaohongshu", url: "https://www.xiaohongshu.com/user/profile/647b93da0000000011003ff2" },
];

export const shownAccounts = () => SOCIAL_ACCOUNTS.filter((a) => (a.url && /^https:\/\//.test(a.url)) || a.qr);
