// Shared helper for file.ts and experience.ts: comments are stored flat
// (self-referencing parent_comment_id) but the UI (Discussion.tsx) expects
// one level of nested `replies`, matching the prototype's shape.

import { cleanHtml } from "@/lib/html/sanitize";
import type { Comment } from "@/lib/types";

export interface CommentRow {
  id: string;
  parent_type: Comment["parentType"];
  parent_id: string;
  parent_comment_id: string | null;
  author_id: string;
  type: Comment["type"];
  body: string;
  body_html?: string | null;
  body_format?: "markdown" | "html" | null;
  created_at: string;
  updated_at?: string | null;
}

export function nestComments(rows: CommentRow[]): Comment[] {
  const byId = new Map<string, Comment>();
  const roots: Comment[] = [];

  for (const row of rows) {
    byId.set(row.id, {
      id: row.id,
      parentType: row.parent_type,
      parentId: row.parent_id,
      authorId: row.author_id,
      type: row.type,
      body: row.body,
      // Re-cleaned on read (defense in depth), just like posts and files.
      bodyHtml: row.body_format === "html" && row.body_html ? cleanHtml(row.body_html) || undefined : undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at ?? undefined,
    });
  }

  for (const row of rows) {
    const comment = byId.get(row.id)!;
    if (row.parent_comment_id) {
      // A reply goes under its comment. If that comment is gone or hidden,
      // the reply goes with it (it would make no sense on its own).
      const parent = byId.get(row.parent_comment_id);
      if (parent) parent.replies = [...(parent.replies ?? []), comment];
    } else {
      roots.push(comment);
    }
  }

  return roots;
}
