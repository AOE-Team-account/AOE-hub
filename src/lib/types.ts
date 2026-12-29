import type { Licence } from "@/lib/files/licences";
// Core domain types for AOEhub.
//
// Phase 1 note: these are the shapes the UI is built against. Phase 2
// (per the project roadmap) replaces src/lib/data/*.ts's in-memory
// implementations with real Supabase queries — these types should map
// closely onto that future Postgres schema, but nothing here is DB-specific.

/** A language code such as "en", "zh-CN" or "es". Three are written by hand; others are added by AI. */
export type LanguageCode = string;

export type MediaType = "document" | "image" | "audio" | "video" | "game" | "app" | "webapp" | "code" | "skill" | "other";

export type FileSection =
  | "curriculum"
  | "games"
  | "books"
  | "cards"
  | "songs"
  | "art"
  | "printables"
  | "apps"
  | "other";

export type Authorship = "original" | "remix" | "notmine";

/** Where a member says they are using the hub from (their own statement). */
export type Region = "china" | "world";

export type ExperienceCategory =
  | "question"
  | "philosophy"
  | "starting-out"
  | "milestones"
  | "struggles"
  | "curriculum-reviews"
  | "reflections"
  | "just-sharing"
  | "videos"
  | "custom";

/** The three tabs of the Buzzora Board. */
export type BuzzKind = "news" | "law" | "regulation";
/** Where a "Videos" pick lives. The hub only links to it; the video is never hosted here. */
export type VideoPlatform = "youtube" | "bilibili" | "tiktok" | "xiaohongshu" | "wechat" | "facebook";
export interface BuzzSource { title: string; url: string; publisher: string; published?: string }

export type CommentType = "question" | "suggestion" | "sharing";

export type ReportReason =
  | "scam"
  | "off-topic"
  | "inappropriate"
  | "paywalled"
  | "copyright"
  | "other";

export type ReportTargetType = "file" | "experience-post" | "comment" | "user" | "profile-picture";


export interface User {
  id: string;
  name: string;
  displayName?: string;
  initials: string;
  /** The signed-in person's own roles (never loaded for anyone else — staff roles are secret). */
  roles: string[];
  /** Public A / V badges (the only roles anyone else can see). */
  badges: ("answerer" | "verified")[];
  isCreator: boolean;
  /** Own standing only: 'suspended' means a reviewer paused the account pending the Creator's review. */
  accountStatus: "active" | "suspended" | "deleted";
  /** Own profile only. Null until chosen. */
  region: Region | null;
  /** Own profile only: the saved interface language. */
  language: string | null;
  /** Set while a one-week restriction is in force (ISO time it ends). */
  restrictedUntil?: string;
  memberSince: string; // ISO date
  followers: number;
  following: number;
  filesCount: number;
  /** Changes whenever the profile picture does (used in the picture address); undefined = no picture. */
  avatarV?: string;
  avatarRingV?: string;
  frame: string;
  background: string;
  postFont: string;
}

export type ScanStatus = "uploading" | "pending" | "clean" | "flagged" | "error";

export interface FileAsset {
  id: string;
  label: string;
  mimeType: string;
  downloads: number;
  scanStatus: ScanStatus;
  sizeBytes: number | null;
  /** A link to another website (nothing is stored or scanned by the hub). */
  isLink?: boolean;
  linkUrl?: string;
  /** "pending" and "hidden" links are shown only to their author and reviewers. */
  linkStatus?: "ok" | "pending" | "hidden";
  /** A hosted game that can be played in the browser. */
  isGame?: boolean;
}

export interface FilePost {
  id: string;
  title: string;
  description: string;
  /** Editor formatting (migration 55), already cleaned on the server; only on single-file reads. */
  descriptionHtml?: string;
  section: FileSection;
  mediaType: MediaType;
  authorship: Authorship;
  remixOfPostId?: string;
  authorId: string;
  views: number;
  likesCount?: number;
  createdAt: string;
  updatedAt?: string;
  assets: FileAsset[];
  madeWithAi?: boolean;
  /** The licence the owner chose for this file (default CC BY-NC 4.0). */
  licence?: Licence;
  /** Preview pictures and videos that passed the check, in order. */
  media?: { id: string; kind: "image" | "video" }[];
}

export interface Comment {
  id: string;
  parentType: "file" | "experience-post";
  parentId: string;
  authorId: string;
  type: CommentType;
  body: string;
  /** Cleaned HTML from the rich-text editor (migration 57), when saved in HTML format. */
  bodyHtml?: string;
  createdAt: string;
  updatedAt?: string;
  replies?: Comment[];
}

export interface ExperiencePost {
  id: string;
  authorId: string;
  category: ExperienceCategory;
  /** The member's own kind, when category is "custom" (migration 54). */
  customKind?: string;
  title?: string;
  body: string;
  /** Editor formatting (migration 55), already cleaned on the server; only on single-post reads. */
  bodyHtml?: string;
  views: number;
  likesCount?: number;
  replyCount: number;
  createdAt: string;
  pinned?: boolean;
  isAnnouncement?: boolean;
  madeWithAi?: boolean;
  /** The picture of the post, if it has one. */
  imageId?: string;
  media?: import("@/lib/media").MediaRef[];
  /** 'experience' (default) or 'buzzora'. */
  board?: "experience" | "buzzora";
  buzzKind?: BuzzKind;
  country?: string;
  sources?: BuzzSource[];
  /** Collected and summarised by the AI (shown with a label). */
  isAi?: boolean;
  /** For "Videos" picks: the address of the video on its own platform. */
  linkUrl?: string;
  linkPlatform?: VideoPlatform;
  /** For human-written Buzzora posts (isAi = false): public avatar info resolved server-side from posted_by. */
  posterAvatar?: PosterAvatar;
}

export interface PosterAvatar {
  userId: string;
  name: string;
  initials: string;
  avatarV?: string;
  avatarRingV?: string;
  frame: string;
}

export interface NotificationItem {
  id: string;
  body: string;
  kind?: string | null;
  data?: Record<string, unknown> | null;
  createdAt: string;
  read: boolean;
}
