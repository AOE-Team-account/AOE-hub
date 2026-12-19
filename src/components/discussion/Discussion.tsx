"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLanguage } from "@/contexts/LanguageContext";
import type { UiKey } from "@/lib/i18n/strings";
import { useAuth } from "@/contexts/AuthContext";
import { friendlyWriteMessage } from "@/lib/i18n/friendly-error";
import type { Comment, CommentType, User } from "@/lib/types";
import { AuthorLink } from "@/components/ui/AuthorLink";
import { publicDisplayName } from "@/lib/profile";
import { Translated } from "@/components/ui/Translated";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { HtmlEditor } from "@/components/ui/HtmlEditorLazy";
import type { HtmlEditorHandle } from "@/components/ui/HtmlEditor";
import { markdownToHtml } from "@/lib/html/markdown-to-html";
import { NoticeBox } from "@/components/review/NoticeBox";
import { CommentMenu } from "@/components/discussion/CommentMenu";
import { CommentBody } from "@/components/discussion/CommentBody";

const TYPE_LABEL_KEY: Record<CommentType, UiKey> = {
  question: "discussion.type.question",
  suggestion: "discussion.type.suggestion",
  sharing: "discussion.type.sharing",
};

type CommentEditPatch = { body: string; bodyHtml?: string; updatedAt: string };

export function Discussion({
  parentType,
  parentId,
  initialComments,
  authors,
  composeLabel,
  postAuthorId,
  notices = {},
}: {
  parentType: "file" | "experience-post";
  parentId: string;
  initialComments: Comment[];
  authors: Record<string, User | undefined>;
  composeLabel: string;
  postAuthorId?: string;
  notices?: Record<string, { tier: string; body: string }>;
}) {
  const { t } = useLanguage();
  const { requireAuth, user } = useAuth();
  const router = useRouter();
  const [comments, setComments] = useState(initialComments);
  const [composeOpen, setComposeOpen] = useState(false);
  const [type, setType] = useState<CommentType>("question");
  const [bodyHtml, setBodyHtml] = useState("");
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Optimistic local state for newly added, edited, or removed comments/replies.
  const [added, setAdded] = useState<{ comment: Comment; parentCommentId: string | null }[]>([]);
  const [edited, setEdited] = useState<Record<string, CommentEditPatch>>({});
  const [removed, setRemoved] = useState<string[]>([]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setComments(initialComments);
  }, [initialComments]);

  const applyEdit = (c: Comment): Comment => {
    const patch = edited[c.id];
    return patch ? { ...c, body: patch.body, bodyHtml: patch.bodyHtml, updatedAt: patch.updatedAt } : c;
  };

  const serverIds = new Set<string>();
  for (const c of comments) { serverIds.add(c.id); for (const r of c.replies ?? []) serverIds.add(r.id); }
  const merged: Comment[] = comments.map((c) => ({ ...c, replies: [...(c.replies ?? [])] }));
  for (const a of added) {
    if (serverIds.has(a.comment.id)) continue;
    if (a.parentCommentId === null) merged.push(a.comment);
    else {
      const parent = merged.find((c) => c.id === a.parentCommentId);
      if (parent) parent.replies = [...(parent.replies ?? []), a.comment];
    }
  }
  const gone = new Set(removed);
  const visible = merged
    .filter((c) => !gone.has(c.id))
    .map((c) => ({
      ...applyEdit(c),
      replies: (c.replies ?? []).filter((r) => !gone.has(r.id)).map(applyEdit),
    }));

  const shownAuthors: Record<string, User | undefined> = user ? { [user.id]: user, ...authors } : authors;
  const isTop = (id: string) => shownAuthors[id]?.badges.some((b) => b === "answerer" || b === "verified") ?? false;
  const sortedComments = [...visible.filter((c) => isTop(c.authorId)), ...visible.filter((c) => !isTop(c.authorId))];

  function openCompose() {
    if (requireAuth()) setComposeOpen((v) => !v);
  }

  async function submit() {
    if (!body.trim() || !user) return;
    setSubmitting(true);
    setError(null);
    const res = await fetch("/api/comments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ parentType, parentId, type, html: bodyHtml }),
    }).catch(() => null);
    const answer = res ? ((await res.json().catch(() => ({}))) as { id?: string; createdAt?: string; body?: string; bodyHtml?: string; error?: string; code?: string }) : { error: "network" };
    setSubmitting(false);
    if (!res?.ok || !answer.id) {
      setError(friendlyWriteMessage(t, { code: answer.code, message: answer.error }, { status: res?.status, writer: user ?? undefined }));
      return;
    }
    setAdded((all) => [
      ...all,
      {
        parentCommentId: null,
        comment: {
          id: answer.id!,
          parentType,
          parentId,
          authorId: user.id,
          type,
          body: answer.body ?? body.trim(),
          bodyHtml: answer.bodyHtml,
          createdAt: answer.createdAt ?? new Date().toISOString(),
        },
      },
    ]);
    setBody("");
    setBodyHtml("");
    setComposeOpen(false);
    router.refresh();
  }

  return (
    <div className="card">
      <p role="heading" aria-level={2} className="title" style={{ marginBottom: 12 }}>{t("discussion.title")}</p>
      {visible.length === 0 && <p className="muted">{t("discussion.none")}</p>}
      {sortedComments.map((comment) => (
        <CommentRow
          key={comment.id}
          comment={comment}
          authors={shownAuthors}
          postAuthorId={postAuthorId}
          notices={notices}
          parentType={parentType}
          parentId={parentId}
          onDeleted={(id) => setRemoved((all) => [...all, id])}
          onEdited={(id, patch) => setEdited((all) => ({ ...all, [id]: patch }))}
          onReplied={(parentCommentId, reply) => setAdded((all) => [...all, { parentCommentId, comment: reply }])}
        />
      ))}

      <Button style={{ width: "100%", marginTop: 12 }} onClick={openCompose}>
        {composeLabel}
      </Button>
      {composeOpen && (
        <div className="compose-inline open">
          <select value={type} onChange={(e) => setType(e.target.value as CommentType)} style={{ marginBottom: 8 }}>
            <option value="question">{t("discussion.type.question")}</option>
            <option value="suggestion">{t("discussion.type.suggestion")}</option>
            <option value="sharing">{t("discussion.type.sharing")}</option>
          </select>
          <HtmlEditor
            placeholder={t("discussion.placeholder")}
            value={bodyHtml}
            onChange={(h, plain) => { setBodyHtml(h); setBody(plain); }}
            minHeight={110}
            maxChars={5000}
          />
          {error && (
            <p className="muted" style={{ color: "#b5471f", marginTop: 6 }}>
              {error}
            </p>
          )}
          <Button variant="primary" style={{ marginTop: 8 }} onClick={submit} disabled={submitting || !body.trim() || body.length > 5000}>
            {submitting ? t("discussion.posting") : t("discussion.post")}
          </Button>
        </div>
      )}
    </div>
  );
}

function InlineCommentEdit({
  comment,
  onSaved,
  onCancel,
}: {
  comment: Comment;
  onSaved: (patch: CommentEditPatch) => void;
  onCancel: () => void;
}) {
  const { t } = useLanguage();
  const { user } = useAuth();
  const router = useRouter();
  const [html, setHtml] = useState(() => comment.bodyHtml || markdownToHtml(comment.body));
  const [plain, setPlain] = useState(comment.body);
  // Read the editor itself when saving, so the saved text is always what the box shows
  // (Dec 18, 2026: a first edit could be saved with the old text).
  const editorApi = useRef<HtmlEditorHandle | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const liveHtml = editorApi.current ? editorApi.current.getHtml() : html;
    const livePlain = editorApi.current ? editorApi.current.getText() : plain;
    if (!livePlain.trim() || livePlain.length > 5000) return;
    setSaving(true);
    setError(null);
    const res = await fetch(`/api/comments/${comment.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ html: liveHtml }),
    }).catch(() => null);
    const answer = res ? ((await res.json().catch(() => ({}))) as { body?: string; bodyHtml?: string; updatedAt?: string; error?: string; code?: string }) : { error: "network" };
    setSaving(false);
    if (!res?.ok || !answer.body) {
      setError(friendlyWriteMessage(t, { code: answer.code, message: answer.error }, { status: res?.status, writer: user ?? undefined }));
      return;
    }
    onSaved({ body: answer.body, bodyHtml: answer.bodyHtml, updatedAt: answer.updatedAt ?? new Date().toISOString() });
    router.refresh();
  }

  return (
    <div style={{ marginTop: 6, marginBottom: 6 }}>
      <HtmlEditor
        value={html}
        onChange={(h, text) => { setHtml(h); setPlain(text); }}
        minHeight={95}
        maxChars={5000}
        apiRef={editorApi}
      />
      {error && <p className="muted" style={{ color: "#b5471f", marginTop: 6 }}>{error}</p>}
      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        <Button variant="primary" size="small" onClick={save} disabled={saving || !plain.trim() || plain.length > 5000}>
          {saving ? t("common.saving") : t("common.save")}
        </Button>
        <Button size="small" onClick={onCancel}>{t("common.cancel")}</Button>
      </div>
    </div>
  );
}

function CommentRow({
  comment,
  authors,
  postAuthorId,
  notices,
  parentType,
  parentId,
  onDeleted,
  onEdited,
  onReplied,
}: {
  comment: Comment;
  authors: Record<string, User | undefined>;
  postAuthorId?: string;
  notices: Record<string, { tier: string; body: string }>;
  parentType: "file" | "experience-post";
  parentId: string;
  onDeleted: (id: string) => void;
  onEdited: (id: string, patch: CommentEditPatch) => void;
  onReplied: (parentCommentId: string, reply: Comment) => void;
}) {
  const { t } = useLanguage();
  const { requireAuth, user } = useAuth();
  const router = useRouter();
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyHtml, setReplyHtml] = useState("");
  const [replyBody, setReplyBody] = useState("");
  const [replying, setReplying] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  function openReply(toName?: string) {
    if (!requireAuth()) return;
    const prefix = toName ? `@${toName} ` : "";
    setReplyBody(prefix);
    setReplyHtml(prefix ? markdownToHtml(prefix) : "");
    setReplyError(null);
    setReplyOpen(true);
  }

  async function sendReply() {
    if (!replyBody.trim() || !user) return;
    setReplying(true);
    setReplyError(null);
    const res = await fetch("/api/comments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        parentType,
        parentId,
        parentCommentId: comment.id,
        type: comment.type,
        html: replyHtml,
      }),
    }).catch(() => null);
    const answer = res ? ((await res.json().catch(() => ({}))) as { id?: string; createdAt?: string; body?: string; bodyHtml?: string; error?: string; code?: string }) : { error: "network" };
    setReplying(false);
    if (!res?.ok || !answer.id) {
      setReplyError(friendlyWriteMessage(t, { code: answer.code, message: answer.error }, { status: res?.status, writer: user ?? undefined }));
      return;
    }
    onReplied(comment.id, {
      id: answer.id,
      parentType,
      parentId,
      authorId: user.id,
      type: comment.type,
      body: answer.body ?? replyBody.trim(),
      bodyHtml: answer.bodyHtml,
      createdAt: answer.createdAt ?? new Date().toISOString(),
    });
    setReplyBody("");
    setReplyHtml("");
    setReplyOpen(false);
    router.refresh();
  }

  const author = authors[comment.authorId];
  const pinned = author?.badges.some((b) => b === "answerer" || b === "verified");
  const verified = author?.badges.includes("verified");

  return (
    <div
      style={{
        borderTop: "1px solid var(--border)",
        paddingTop: 10,
        marginBottom: 10,
        ...(verified ? { background: "var(--pin-bg)", borderRadius: 8, padding: "10px 10px 2px" } : {}),
      }}
    >
      <div className="row wrap" style={{ gap: 6, marginBottom: 4 }}>
        {pinned && <Badge variant="neutral">{t("discussion.pinned")}</Badge>}
        <Badge variant="neutral">{t(TYPE_LABEL_KEY[comment.type])}</Badge>
        {author && <AuthorLink userId={author.id} name={publicDisplayName(author)} badges={author.badges} />}
        <span className="tiny">
          {new Date(comment.createdAt).toLocaleDateString()}
          {comment.updatedAt ? ` · ${t("discussion.edited")}` : ""}
        </span>
        <CommentMenu commentId={comment.id}
          authorId={comment.authorId}
          onDeleted={onDeleted}
          onEdit={() => setEditingId(comment.id)}
        />
      </div>
      <NoticeBox notice={notices[comment.id]} itemKey={`comment:${comment.id}`} />
      {editingId === comment.id ? (
        <InlineCommentEdit
          comment={comment}
          onSaved={(patch) => { onEdited(comment.id, patch); setEditingId(null); }}
          onCancel={() => setEditingId(null)}
        />
      ) : (
        <Translated
          type="comment"
          id={comment.id}
          field="body"
          text={comment.body}
          html={comment.bodyHtml}
          rich
          note
          className="muted"
          style={{ margin: 0 }}
          wrapBody={(node) => <CommentBody>{node}</CommentBody>}
        />
      )}
      <p className="tiny" style={{ margin: "4px 0 0" }}>
        <button type="button" className="link-btn" onClick={() => openReply()}>{t("discussion.reply")}</button>
      </p>
      {comment.replies?.map((reply) => {
        const replyAuthor = authors[reply.authorId];
        return (
          <div className="reply" key={reply.id}>
            <div className="row" style={{ gap: 6, marginBottom: 2 }}>
              <span style={{ fontSize: 12, fontWeight: 500 }}>{replyAuthor?.name}</span>
              {reply.authorId === postAuthorId && <Badge style={{ fontSize: 10 }}>{t("discussion.author")}</Badge>}
              {reply.updatedAt && <span className="tiny">· {t("discussion.edited")}</span>}
              <CommentMenu commentId={reply.id}
                authorId={reply.authorId}
                onDeleted={onDeleted}
                onEdit={() => setEditingId(reply.id)}
              />
            </div>
            <NoticeBox notice={notices[reply.id]} itemKey={`comment:${reply.id}`} />
            {editingId === reply.id ? (
              <InlineCommentEdit
                comment={reply}
                onSaved={(patch) => { onEdited(reply.id, patch); setEditingId(null); }}
                onCancel={() => setEditingId(null)}
              />
            ) : (
              <Translated
                type="comment"
                id={reply.id}
                field="body"
                text={reply.body}
                html={reply.bodyHtml}
                rich
                note
                className="muted"
                style={{ margin: 0, fontSize: 13 }}
                wrapBody={(node) => <CommentBody>{node}</CommentBody>}
              />
            )}
            <p className="tiny" style={{ margin: "2px 0 0" }}>
              <button type="button" className="link-btn" onClick={() => openReply(replyAuthor?.name)}>{t("discussion.reply")}</button>
            </p>
          </div>
        );
      })}
      {replyOpen && (
        <div className="reply" style={{ marginTop: 8 }}>
          <HtmlEditor
            placeholder={t("discussion.replyPlaceholder")}
            value={replyHtml}
            onChange={(h, plain) => { setReplyHtml(h); setReplyBody(plain); }}
            minHeight={90}
            maxChars={5000}
          />
          {replyError && <p className="muted" style={{ color: "#b5471f", marginTop: 6 }}>{replyError}</p>}
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <Button variant="primary" size="small" onClick={sendReply} disabled={replying || !replyBody.trim() || replyBody.length > 5000}>
              {replying ? t("discussion.posting") : t("discussion.replyPost")}
            </Button>
            <Button size="small" onClick={() => setReplyOpen(false)}>{t("common.cancel")}</Button>
          </div>
        </div>
      )}
    </div>
  );
}
