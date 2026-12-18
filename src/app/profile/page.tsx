"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuth, useRequireAuthPage } from "@/contexts/AuthContext";
import { useTheme, type FontCode } from "@/contexts/ThemeContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { createClient } from "@/lib/supabase/client";
import { VerifiedPinsCard } from "@/components/profile/VerifiedPinsCard";
import { EditContentModal, type EditKind } from "@/components/ui/EditContentModal";
import { Translated } from "@/components/ui/Translated";
import { cardParts } from "@/lib/text/preview";
import { CardPreview } from "@/components/ui/CardPreview";
import { Button } from "@/components/ui/Button";
import { Avatar } from "@/components/profile/Avatar";
import { AuthorAvatar } from "@/components/ui/AuthorAvatar";
import { BACKGROUND_CODES, FONT_CODES, FRAME_CODES } from "@/lib/profile-look";
import { formatBytes } from "@/lib/format";
import type { UiKey } from "@/lib/i18n/strings";
import type { ExperiencePost, FilePost } from "@/lib/types";

export default function ProfilePage() {
  const { t, lang } = useLanguage();
  const { user, refreshProfile } = useAuth();
  const { setFontChoice } = useTheme();
  useRequireAuthPage("/");
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [frame, setFrame] = useState("none");
  const [background, setBackground] = useState("none");
  const [postFont, setPostFont] = useState("default");
  const [pictureMsg, setPictureMsg] = useState<string | null>(null);
  const [pictureBusy, setPictureBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [myFiles, setMyFiles] = useState<FilePost[]>([]);
  const [myPosts, setMyPosts] = useState<ExperiencePost[]>([]);
  // The item whose "Update" form is open (it had no form before, so the button did nothing).
  const [editingItem, setEditingItem] = useState<{ kind: EditKind; id: string } | null>(null);

  useEffect(() => {
    // Seeds the edit form from the auth-provided user once it's loaded —
    // can't be known until the async session/profile fetch resolves.
    if (user) {
      /* eslint-disable react-hooks/set-state-in-effect */
      setName(user.name);
      setDisplayName(user.displayName ?? "");
      setFrame(user.frame);
      setBackground(user.background);
      setPostFont(user.postFont);
      /* eslint-enable react-hooks/set-state-in-effect */
    }
  }, [user]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      const supabase = createClient();
      const [{ data: files }, { data: posts }] = await Promise.all([
        supabase.from("file_posts").select("id, author_id, title, description, section, media_type, authorship, remix_of_post_id, views, created_at, updated_at").eq("author_id", user.id).order("created_at", { ascending: false }),
        supabase
          .from("experience_posts")
          .select("id, author_id, category, title, body, views, created_at, pinned, is_announcement, board, link_url")
          .eq("author_id", user.id)
          .eq("is_announcement", false)
          .order("created_at", { ascending: false }),
      ]);
      if (cancelled) return;
      setMyFiles(
        (files ?? []).map((f) => ({
          id: f.id,
          title: f.title,
          description: f.description,
          section: f.section,
          mediaType: f.media_type,
          authorship: f.authorship,
          remixOfPostId: f.remix_of_post_id ?? undefined,
          authorId: f.author_id,
          views: f.views,
          createdAt: f.created_at,
          updatedAt: f.updated_at ?? undefined,
          assets: [],
        }))
      );
      setMyPosts(
        (posts ?? []).map((p) => ({
          id: p.id,
          authorId: p.author_id,
          category: p.category ?? "just-sharing",
          title: p.title ?? undefined,
          body: p.body,
          views: p.views,
          replyCount: 0,
          createdAt: p.created_at,
          pinned: p.pinned,
          isAnnouncement: p.is_announcement,
          board: p.board ?? "experience",
          linkUrl: p.link_url ?? undefined,
        }))
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  if (!user) return null;

  async function saveProfile() {
    if (!user) return;
    setSaving(true);
    const supabase = createClient();
    await supabase.from("profiles").update({ name: name.trim(), display_name: displayName.trim() || null, profile_frame: frame, profile_background: background, post_font: postFont }).eq("id", user.id);
    setFontChoice(postFont as FontCode);
    setSaving(false);
    setEditing(false);
    await refreshProfile();
  }

  async function uploadPicture(file: File | undefined) {
    if (!file) return;
    setPictureBusy(true);
    setPictureMsg(null);
    const form = new FormData();
    form.set("file", file);
    const res = await fetch("/api/profile/picture", { method: "POST", body: form });
    setPictureBusy(false);
    if (!res.ok) return setPictureMsg(t("profile.pictureError", { size: formatBytes(5 * 1024 * 1024) }));
    await refreshProfile();
  }

  async function removePicture() {
    setPictureBusy(true);
    await fetch("/api/profile/picture", { method: "DELETE" });
    setPictureBusy(false);
    await refreshProfile();
  }

  async function deleteFile(id: string) {
    if (!confirm(t("profile.confirmDeleteFile"))) return;
    const res = await fetch("/api/my-content/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "file", id }) });
    if (!res.ok) return window.alert(t("profile.deleteFailed"));
    setMyFiles((files) => files.filter((f) => f.id !== id));
  }

  async function deletePost(id: string) {
    if (!confirm(t("profile.confirmDeletePost"))) return;
    const res = await fetch("/api/my-content/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "post", id }) });
    if (!res.ok) return window.alert(t("profile.deleteFailed"));
    setMyPosts((posts) => posts.filter((p) => p.id !== id));
  }

  return (
    <>
      <div className="card row between">
        <div className="row" style={{ gap: 14 }}>
          <Avatar userId={user.id} initials={user.initials} avatarV={user.avatarV} frame={user.frame} />
          <div>
            <p role="heading" aria-level={2} className="title" style={{ margin: 0, color: "inherit" }}>{user.name}</p>
            <p className="tiny" style={{ color: "inherit", opacity: 0.8 }}>
              {t("profile.memberSince", { date: new Date(user.memberSince).toLocaleDateString(lang, { month: "long", year: "numeric" }) })}
            </p>
          </div>
        </div>
        <Button size="small" onClick={() => setEditing((e) => !e)}>{t("profile.edit")}</Button>
      </div>

      <div className={`compose-inline${editing ? " open" : ""}`}>
        <label className="field-label" style={{ marginTop: 0 }}>{t("profile.picture")}</label>
        <div className="row wrap" style={{ gap: 8 }}>
          <label className="btn small" style={{ cursor: "pointer" }}>
            {pictureBusy ? t("common.saving") : t("profile.choosePicture")}
            <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" style={{ display: "none" }} disabled={pictureBusy} onChange={(e) => { uploadPicture(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
          {user.avatarV && <button className="btn small" type="button" disabled={pictureBusy} onClick={removePicture}>{t("profile.removePicture")}</button>}
        </div>
        <p className="tiny" style={{ marginTop: 4 }}>{t("profile.pictureHelp")}</p>
        {pictureMsg && <p className="tiny" style={{ color: "#b5471f" }}>{pictureMsg}</p>}
        <label className="field-label">{t("profile.frame")}</label>
        <select value={frame} onChange={(e) => setFrame(e.target.value)}>
          {FRAME_CODES.map((c) => <option key={c} value={c}>{t(`profile.frame.${c}` as UiKey)}</option>)}
        </select>
        <label className="field-label">{t("profile.background")}</label>
        <select value={background} onChange={(e) => setBackground(e.target.value)}>
          {BACKGROUND_CODES.map((c) => <option key={c} value={c}>{t(`profile.background.${c}` as UiKey)}</option>)}
        </select>
        <label className="field-label">{t("profile.font")}</label>
        <select value={postFont} onChange={(e) => setPostFont(e.target.value)}>
          {FONT_CODES.map((c) => <option key={c} value={c}>{t(`profile.font.${c}` as UiKey)}</option>)}
        </select>
        <p className="tiny" style={{ marginTop: 6 }}>{t("profile.lookHelp")}</p>
        <label className="field-label">{t("profile.name")}</label>
        <input value={name} onChange={(e) => setName(e.target.value)} />
        <label className="field-label">{t("profile.displayName")}</label>
        <input
          placeholder={t("profile.displayNamePlaceholder")}
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
        />
        <Button variant="primary" size="small" style={{ marginTop: 12 }} disabled={saving} onClick={saveProfile}>
          {saving ? t("common.saving") : t("common.save")}
        </Button>
      </div>

      {(user.roles.includes("creator") || user.roles.includes("watcher") || user.roles.includes("deacon")) && (
        <div className="card row wrap" style={{ gap: 8 }}>
          {/* Only the person themselves ever sees these; the panel pages
              re-check the role on the server for every request. */}
          {user.roles.includes("creator") && <Link href="/creator" className="btn small">{t("profile.openCreator")}</Link>}
          {user.roles.includes("watcher") && <Link href="/mod" className="btn small">{t("profile.openWatcher")}</Link>}
          {!user.roles.includes("watcher") && user.roles.includes("deacon") && (
            <Link href="/mod" className="btn small">{t("profile.openDeacon")}</Link>
          )}
        </div>
      )}

      {(user.badges.includes("verified") || user.badges.includes("answerer")) && <VerifiedPinsCard />}

      <div className="card row wrap" style={{ gap: 18 }}>
        <Stat label={t("profile.files")} value={String(myFiles.length)} />
        <Stat label={t("profile.followers")} value={user.followers.toLocaleString()} />
        <Stat label={t("profile.following")} value={user.following.toLocaleString()} />
      </div>
      <p className="tiny" style={{ marginBottom: 12 }}><Link href="/appeal" style={{ color: "var(--accent-link)" }}>{t("appeal.link")}</Link></p>

      <p className="label" style={{ fontWeight: 500, margin: "0 0 8px" }}>{t("profile.myFiles")}</p>
      {myFiles.length === 0 && <p className="muted">{t("profile.noFiles")}</p>}
      <div className="board-grid">
      {myFiles.map((f) => (
        <div className="card board-card profile-card" key={f.id}>
          <div className="row wrap card-meta" style={{ gap: 6, marginBottom: 6 }}>
            <AuthorAvatar userId={user.id} name={user.name} initials={user.initials} avatarV={user.avatarV} frame={user.frame} />
            <span style={{ fontWeight: 500, fontSize: 13 }}>{user.name}</span>
          </div>
          <Translated type="file" id={f.id} field="title" text={f.title} previewWords={40} className="title card-title" style={{ margin: "0 0 4px" }} />
          <Translated type="file" id={f.id} field="description" text={cardParts(f.title, f.description).preview || " "} className="muted card-body" previewWords={40} />
          <div className="row between wrap card-foot" style={{ gap: 6 }}>
          <p className="tiny" style={{ margin: 0 }}>{t("files.views", { n: f.views.toLocaleString() })}</p>
          <div className="row card-actions" style={{ gap: 6 }}>
            <Button size="small" onClick={() => setEditingItem({ kind: "file", id: f.id })}>{t("profile.update")}</Button>
            <Button size="small" variant="danger" onClick={() => deleteFile(f.id)}>
              {t("common.delete")}
            </Button>
          </div>
          </div>
          <Link href={`/files/${f.id}`} className="card-cover" aria-label={f.title} tabIndex={-1} />
        </div>
      ))}
      </div>

      <p className="label" style={{ fontWeight: 500, margin: "18px 0 8px" }}>{t("profile.myPosts")}</p>
      {myPosts.length === 0 && <p className="muted">{t("profile.noPosts")}</p>}
      <div className="board-grid">
      {myPosts.map((p) => (
        <div className="card board-card profile-card" key={p.id}>
          <div className="row wrap card-meta" style={{ gap: 6, marginBottom: 6 }}>
            {p.board === "buzzora" || p.linkUrl ? <AuthorAvatar logo name="AOEhub" /> : <AuthorAvatar userId={user.id} name={user.name} initials={user.initials} avatarV={user.avatarV} frame={user.frame} />}
            <span style={{ fontWeight: 500, fontSize: 13 }}>{p.board === "buzzora" || p.linkUrl ? "AOEhub" : user.name}</span>
          </div>
          <CardPreview type="experience-post" id={p.id} title={p.title} body={p.body} words={40} />
          <div className="row between wrap card-foot" style={{ gap: 6 }}>
          <p className="tiny" style={{ margin: 0 }}>{t("exp.viewsReplies", { views: p.views.toLocaleString(), replies: p.replyCount })}</p>
          <div className="row card-actions" style={{ gap: 6 }}>
            <Button size="small" onClick={() => setEditingItem({ kind: "post", id: p.id })}>{t("profile.update")}</Button>
            <Button size="small" variant="danger" onClick={() => deletePost(p.id)}>
              {t("common.delete")}
            </Button>
          </div>
          </div>
          <Link href={p.board === "buzzora" ? `/buzzora/${p.id}` : `/experience/${p.id}`} className="card-cover" aria-label={p.title ?? undefined} tabIndex={-1} />
        </div>
      ))}
      </div>
      {editingItem && (
        <EditContentModal
          kind={editingItem.kind}
          id={editingItem.id}
          onClose={() => setEditingItem(null)}
          onSaved={(v) => {
            const { kind, id } = editingItem;
            if (kind === "file") setMyFiles((list) => list.map((f) => (f.id === id ? { ...f, title: v.title ?? f.title, description: v.text } : f)));
            else setMyPosts((list) => list.map((p) => (p.id === id ? { ...p, body: v.text } : p)));
            setEditingItem(null);
          }}
        />
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat-block">
      <p className="tiny" style={{ margin: 0 }}>{label}</p>
      <p role="heading" aria-level={2} className="title" style={{ margin: 0 }}>{value}</p>
    </div>
  );
}
