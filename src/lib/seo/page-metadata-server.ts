import "server-only";
import { cache } from "react";
import type { Metadata } from "next";
import { getExperiencePostById } from "@/lib/data/experience";
import { getFilePostById } from "@/lib/data/files";
import { getServerT } from "@/lib/i18n/server";
import { getCachedTranslations } from "@/lib/translate/content";
import { DEFAULT_DESCRIPTION, itemDescription, itemTitle, pageMetadata, shownText, tabTitle } from "./page-metadata";
import type { UiKey } from "@/lib/i18n/strings";

// One load per request, shared by generateMetadata and the page itself.
export const loadExperiencePost = cache((id: string) => getExperiencePostById(id));
export const loadFilePost = cache((id: string) => getFilePostById(id));

type Tr = { text: string | null } | undefined;

/** Cached translations only (never starts a new paid AI translation), in the visitor's language. */
async function cached(lang: string, items: { type: "experience-post" | "file"; id: string; field: string; text: string }[]) {
  return getCachedTranslations(lang, items).catch(() => ({} as Record<string, { text: string | null }>));
}

export async function experiencePostMetadata(postId: string, board: "experience" | "buzzora"): Promise<Metadata> {
  const post = await loadExperiencePost(postId).catch(() => undefined);
  const { lang, t } = await getServerT();
  const boardTitle = tabTitle(t(board === "buzzora" ? "tabs.buzzora" : "tabs.experience"));
  if (!post || (board === "buzzora") !== (post.board === "buzzora")) return { title: boardTitle };
  const tr = await cached(lang, [
    ...(post.title ? [{ type: "experience-post" as const, id: post.id, field: "title", text: post.title }] : []),
    { type: "experience-post" as const, id: post.id, field: "body", text: post.body },
  ]);
  const title = shownText(post.title, tr["experience-post:" + post.id + ":title"] as Tr);
  const body = shownText(post.body, tr["experience-post:" + post.id + ":body"] as Tr);
  // A title taken from the body's first heading is already in the (translated) body.
  const ownTitle = post.title && title ? title : post.title ? post.title : null;
  return pageMetadata(tabTitle(itemTitle(ownTitle, body)), itemDescription(body, ownTitle), "article");
}

export async function filePostMetadata(fileId: string): Promise<Metadata> {
  const file = await loadFilePost(fileId).catch(() => undefined);
  const { lang, t } = await getServerT();
  if (!file) return { title: tabTitle(t("tabs.files")) };
  const title0 = file.title ?? "";
  const desc0 = file.description ?? "";
  const tr = await cached(lang, [
    { type: "file" as const, id: file.id, field: "title", text: title0 },
    { type: "file" as const, id: file.id, field: "description", text: desc0 },
  ]);
  const title = shownText(title0, tr["file:" + file.id + ":title"] as Tr);
  const desc = shownText(desc0, tr["file:" + file.id + ":description"] as Tr);
  return pageMetadata(tabTitle(itemTitle(title, desc)), itemDescription(desc, title), "article");
}

export async function boardMetadata(key: UiKey): Promise<Metadata> {
  const { t } = await getServerT();
  return pageMetadata(tabTitle(t(key)), DEFAULT_DESCRIPTION);
}
