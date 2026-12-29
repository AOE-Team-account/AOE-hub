// Data-access layer for the File Board — queries the real `file_posts` /
// `file_assets` / `comments` tables.

import { cleanLicence, DEFAULT_LICENCE } from "@/lib/files/licences";
import { createClient } from "@/lib/supabase/server";
import { cleanHtml } from "@/lib/html/sanitize";
import type { FilePost, FileAsset, Comment } from "@/lib/types";
import { mediaFor } from "./media";
import { nestComments, type CommentRow } from "./comments";

// Columns visitors and members may read (migration 50 hides deleted_by and deleted_reason), so never select("*") here.
const FILE_COLUMNS =
  "id, author_id, title, description, section, media_type, authorship, remix_of_post_id, views, likes_count, changelog, created_at, updated_at, made_with_ai, deleted_at, licence";
// A single file also reads its editor formatting (migration 55).
const FILE_DETAIL_COLUMNS = FILE_COLUMNS + ", description_html, description_format";
const COMMENT_COLUMNS =
  "id, parent_type, parent_id, parent_comment_id, author_id, type, body, body_html, body_format, created_at, updated_at, deleted_at";

interface FilePostRow {
  id: string;
  author_id: string;
  title: string;
  description: string;
  section: FilePost["section"];
  media_type: FilePost["mediaType"];
  authorship: FilePost["authorship"];
  remix_of_post_id: string | null;
  views: number;
  likes_count?: number | null;
  created_at: string;
  updated_at: string | null;
  made_with_ai: boolean | null;
  licence?: string | null;
  description_html?: string | null;
  description_format?: "markdown" | "html" | null;
}

interface FileAssetRow {
  id: string;
  file_post_id: string;
  label: string;
  mime_type: string | null;
  downloads: number;
  scan_status: FileAsset["scanStatus"];
  size_bytes: number | null;
  is_link: boolean | null;
  link_url: string | null;
  is_game: boolean | null;
  link_status?: "ok" | "pending" | "hidden" | null;
}

function fromRow(row: FilePostRow, assets: FileAsset[]): FilePost {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    // Cleaned AGAIN here (defense in depth): only allowlisted HTML ever reaches the page.
    descriptionHtml: row.description_format === "html" && row.description_html ? cleanHtml(row.description_html) || undefined : undefined,
    section: row.section,
    mediaType: row.media_type,
    authorship: row.authorship,
    remixOfPostId: row.remix_of_post_id ?? undefined,
    authorId: row.author_id,
    views: row.views,
    likesCount: row.likes_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? undefined,
    assets,
    madeWithAi: row.made_with_ai ?? false,
    licence: cleanLicence(row.licence) ?? DEFAULT_LICENCE,
  };
}

async function assetsFor(postIds: string[]): Promise<Record<string, FileAsset[]>> {
  if (postIds.length === 0) return {};
  const supabase = await createClient();
  // Only the display columns: where a file is stored is server-only (AOE-SEC-25).
  const { data } = await supabase
    .from("file_assets")
    .select("id, file_post_id, label, mime_type, downloads, scan_status, size_bytes, is_link, link_url, is_game, link_status")
    .in("file_post_id", postIds);

  const byPost: Record<string, FileAsset[]> = {};
  for (const row of (data ?? []) as FileAssetRow[]) {
    const asset: FileAsset = {
      id: row.id,
      label: row.label,
      mimeType: row.mime_type ?? "",
      downloads: row.downloads,
      scanStatus: row.scan_status,
      sizeBytes: row.size_bytes,
      isLink: row.is_link ?? false,
      linkUrl: row.link_url ?? undefined,
      linkStatus: row.link_status ?? "ok",
      isGame: row.is_game ?? false,
    };
    byPost[row.file_post_id] = [...(byPost[row.file_post_id] ?? []), asset];
  }
  return byPost;
}

export async function listFilePosts(): Promise<FilePost[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("file_posts").select(FILE_COLUMNS).eq("upload_status", "ready").order("created_at", { ascending: false });

  const rows = (data ?? []) as FilePostRow[];
  const ids = rows.map((r) => r.id);
  const [assets, media] = await Promise.all([assetsFor(ids), mediaFor("file", ids)]);
  return rows.map((row) => ({ ...fromRow(row, assets[row.id] ?? []), media: media[row.id] ?? [] }));
}

export async function getFilePostById(id: string): Promise<FilePost | undefined> {
  const supabase = await createClient();
  const { data } = await supabase.from("file_posts").select(FILE_DETAIL_COLUMNS).eq("id", id).single();
  if (!data) return undefined;
  const [assets, media] = await Promise.all([assetsFor([id]), mediaFor("file", [id])]);
  return { ...fromRow(data as unknown as FilePostRow, assets[id] ?? []), media: media[id] ?? [] };
}

export async function listFileComments(fileId: string): Promise<Comment[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("comments")
    .select(COMMENT_COLUMNS)
    .eq("parent_type", "file")
    .eq("parent_id", fileId)
    .order("created_at", { ascending: true });

  return nestComments((data ?? []) as CommentRow[]);
}

export interface FilePostUpdateItem {
  id: string;
  note: string;
  version?: string;
  updateDate?: string;
  oldFileName?: string;
  newFileName?: string;
  createdAt: string;
}

export async function listFilePostUpdates(filePostId: string): Promise<FilePostUpdateItem[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("file_post_updates")
    .select("id, note, version, update_date, old_file_name, new_file_name, created_at")
    .eq("file_post_id", filePostId)
    .order("created_at", { ascending: false })
    .limit(30);
  return (data ?? []).map((r) => ({
    id: r.id as string,
    note: r.note as string,
    version: (r.version as string | null) ?? undefined,
    updateDate: (r.update_date as string | null) ?? undefined,
    oldFileName: (r.old_file_name as string | null) ?? undefined,
    newFileName: (r.new_file_name as string | null) ?? undefined,
    createdAt: r.created_at as string,
  }));
}
