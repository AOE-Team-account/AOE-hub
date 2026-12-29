"use client";

import Link from "next/link";
import { pluralKey } from "@/lib/i18n/plural";
import { isLinksOnlyPost } from "@/lib/files/link-posts";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth, useRequireAuthPage } from "@/contexts/AuthContext";
import { useTheme, type FontCode } from "@/contexts/ThemeContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { createClient } from "@/lib/supabase/client";
import { VerifiedPinsCard } from "@/components/profile/VerifiedPinsCard";
import { EditContentModal, type EditKind } from "@/components/ui/EditContentModal";
import { cardParts } from "@/lib/text/preview";
import { CardPreview } from "@/components/ui/CardPreview";
import { Button } from "@/components/ui/Button";
import { Avatar } from "@/components/profile/Avatar";
import { AvatarCropModal } from "@/components/profile/AvatarCropModal";
import { AuthorAvatar } from "@/components/ui/AuthorAvatar";
import { BACKGROUND_CODES, BUILTIN_FRAME_CODES, FONT_CODES, lookBackgroundStyle } from "@/lib/profile-look";
import { publicDisplayName } from "@/lib/profile";
import { formatBytes } from "@/lib/format";
import type { UiKey } from "@/lib/i18n/strings";
import type { ExperiencePost, FilePost } from "@/lib/types";

export default function ProfilePage() {
  const { t, lang } = useLanguage();
  const { user, refreshProfile, patchUser } = useAuth();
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
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [ringMsg, setRingMsg] = useState<string | null>(null);
  const [ringBusy, setRingBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [myFiles, setMyFiles] = useState<FilePost[]>([]);
  const [myPosts, setMyPosts] = useState<ExperiencePost[]>([]);
  // Until the lists are loaded, show "Loading…" instead of "0" and "No files yet.".
  const [listsLoaded, setListsLoaded] = useState(false);
  const [editingItem, setEditingItem] = useState<{ kind: EditKind; id: string } | null>(null);
  const router = useRouter();
  const [savedNotice, setSavedNotice] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (savedTimer.current) clearTimeout(savedTimer.current); }, []);

  useEffect(() => {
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
        supabase.from("file_posts").select("id, author_id, title, description, section, media_type, authorship, remix_of_post_id, views, likes_count, created_at, updated_at").eq("author_id", user.id).eq("upload_status", "ready").order("created_at", { ascending: false }),
        supabase
          .from("experience_posts")
          .select("id, author_id, category, title, body, views, likes_count, created_at, pinned, is_announcement, board, link_url")
          .eq("author_id", user.id)
          .eq("is_announcement", false)
          .order("created_at", { ascending: false }),
      ]);
      if (cancelled) return;
      // Which of my posts hold only links, so Delete can ask "Delete this link post?".
      const fileIds = (files ?? []).map((f) => f.id);
      const { data: assetRows } = fileIds.length
        ? await supabase.from("file_assets").select("file_post_id, is_link, link_url").in("file_post_id", fileIds)
        : { data: [] as { file_post_id: string; is_link: boolean | null; link_url: string | null }[] };
      if (cancelled) return;
      const assetsByPost = new Map<string, { is_link: boolean | null; link_url: string | null }[]>();
      for (const a of (assetRows ?? []) as { file_post_id: string; is_link: boolean | null; link_url: string | null }[]) {
        assetsByPost.set(a.file_post_id, [...(assetsByPost.get(a.file_post_id) ?? []), a]);
      }
      setListsLoaded(true);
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
          likesCount: f.likes_count ?? 0,
          createdAt: f.created_at,
          updatedAt: f.updated_at ?? undefined,
          assets: (assetsByPost.get(f.id) ?? []).map((a, i) => ({
            id: `${f.id}-${i}`,
            label: "",
            mimeType: "",
            downloads: 0,
            scanStatus: "clean" as const,
            sizeBytes: null,
            isLink: a.is_link ?? false,
            linkUrl: a.link_url ?? undefined,
          })),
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
          likesCount: p.likes_count ?? 0,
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

  const shownName = publicDisplayName(user);

  async function saveProfile() {
    if (!user) return;
    setSaving(true);
    setSaveError(null);
    const cleanName = name.trim() || user.name;
    const cleanDisplay = displayName.trim() || null;
    const supabase = createClient();
    const { error } = await supabase
      .from("profiles")
      .update({
        name: cleanName,
        display_name: cleanDisplay,
        profile_frame: frame,
        profile_background: background,
        post_font: postFont,
      })
      .eq("id", user.id);
    setSaving(false);
    if (error) {
      setSaveError(error.message || t("profile.saveError"));
      return;
    }
    setFontChoice(postFont as FontCode);
    patchUser({ name: cleanName, displayName: cleanDisplay ?? undefined, frame, background, postFont });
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
    setCropFile(null);
    if (!res.ok) return setPictureMsg(t("profile.pictureError", { size: formatBytes(5 * 1024 * 1024) }));
    const data = (await res.json().catch(() => ({}))) as { avatarV?: string };
    if (data.avatarV) patchUser({ avatarV: data.avatarV });
    await refreshProfile();
  }

  async function removePicture() {
    setPictureBusy(true);
    const res = await fetch("/api/profile/picture", { method: "DELETE" });
    setPictureBusy(false);
    if (res.ok) patchUser({ avatarV: undefined });
    await refreshProfile();
  }

  async function uploadRing(file: File | undefined) {
    if (!file) return;
    setRingBusy(true);
    setRingMsg(null);
    const form = new FormData();
    form.set("file", file);
    const res = await fetch("/api/profile/ring", { method: "POST", body: form });
    setRingBusy(false);
    if (!res.ok) return setRingMsg(t("profile.ringError", { size: formatBytes(3 * 1024 * 1024) }));
    const data = (await res.json().catch(() => ({}))) as { avatarRingV?: string; frame?: string };
    setFrame("custom");
    patchUser({ avatarRingV: data.avatarRingV ?? String(Date.now()).slice(-8), frame: data.frame ?? "custom" });
    await refreshProfile();
  }

  async function removeRing() {
    setRingBusy(true);
    const res = await fetch("/api/profile/ring", { method: "DELETE" });
    setRingBusy(false);
    if (frame === "custom") setFrame("none");
    if (res.ok) patchUser({ avatarRingV: undefined, frame: frame === "custom" ? "none" : user?.frame });
    await refreshProfile();
  }

  async function deleteFile(id: string) {
    if (deletingId === id) return;
    if (!confirm(t(isLinksOnlyPost(myFiles.find((f) => f.id === id)?.assets) ? "profile.confirmDeleteLink" : "profile.confirmDeleteFile"))) return;
    setDeletingId(id);
    try {
      const res = await fetch("/api/my-content/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "file", id }) });
      if (!res.ok && res.status !== 404) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        return window.alert(body.error || t("profile.deleteFailed"));
      }
      setMyFiles((files) => files.filter((f) => f.id !== id));
    } finally {
      setDeletingId(null);
    }
  }

  async function deletePost(id: string) {
    if (deletingId === id) return;
    if (!confirm(t("profile.confirmDeletePost"))) return;
    setDeletingId(id);
    try {
      const res = await fetch("/api/my-content/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "post", id }) });
      if (!res.ok && res.status !== 404) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        return window.alert(body.error || t("profile.deleteFailed"));
      }
      setMyPosts((posts) => posts.filter((p) => p.id !== id));
    } finally {
      setDeletingId(null);
    }
  }

  const picturePickerButton = (
    <label className="btn-pill-accent profile-picture-cta">
      <span aria-hidden="true">📷</span>
      <span>{pictureBusy ? t("common.saving") : t("profile.choosePicture")}</span>
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        style={{ display: "none" }}
        disabled={pictureBusy}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) setCropFile(f);
          e.target.value = "";
        }}
      />
    </label>
  );

  return (
    <>
      {savedNotice && (
        <p role="status" className="ok-msg" style={{ margin: "0 0 10px" }}>{t("edit.saved")}</p>
      )}
      <div
        className={`card row between wrap${background === "night" ? " profile-header-night" : ""}`}
        style={{ gap: 12, ...lookBackgroundStyle({ background }) }}
      >
        <div className="row" style={{ gap: 14 }}>
          <Avatar userId={user.id} initials={user.initials} avatarV={user.avatarV} ringV={user.avatarRingV} frame={user.frame} size={60} />
          <div>
            <p role="heading" aria-level={2} className="title" style={{ margin: 0, color: "inherit" }}>{user.name}</p>
            {user.displayName && user.displayName.trim() && user.displayName.trim() !== user.name && (
              <p className="tiny" style={{ margin: "2px 0 0", opacity: 0.8 }}>{t("profile.displayName")}: {user.displayName}</p>
            )}
            <p className="tiny" style={{ color: "inherit", opacity: 0.8 }}>
              {t("profile.memberSince", { date: new Date(user.memberSince).toLocaleDateString(lang, { month: "long", year: "numeric" }) })}
            </p>
          </div>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <Button size="small" onClick={() => setEditing((e) => !e)}>{t("profile.edit")}</Button>
        </div>
      </div>

      {pictureMsg && <p className="tiny" style={{ color: "#b5471f", margin: "6px 0" }}>{pictureMsg}</p>}

      <div className={`compose-inline${editing ? " open" : ""}`}>
        <label className="field-label" style={{ marginTop: 0 }}>{t("profile.picture")}</label>
        <div className="row wrap" style={{ gap: 8 }}>
          {picturePickerButton}
          {user.avatarV && <button className="btn small" type="button" disabled={pictureBusy} onClick={removePicture}>{t("profile.removePicture")}</button>}
        </div>
        <p className="tiny" style={{ margin: "4px 0 0" }}>{t("profile.pictureHelp")}</p>

        <label className="field-label" htmlFor="profile-name">{t("profile.name")}</label>
        <input id="profile-name" value={name} onChange={(e) => setName(e.target.value)} />
        <label className="field-label" htmlFor="profile-display-name">{t("profile.displayName")}</label>
        <input
          id="profile-display-name"
          placeholder={t("profile.displayNamePlaceholder")}
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
        />
        <p className="tiny" style={{ margin: "4px 0 0" }}>{t("profile.displayNameHelp")}</p>

        <label className="field-label">{t("profile.frame")}</label>
        <div className="avatar-ring-picker">
          {BUILTIN_FRAME_CODES.map((c) => (
            <button
              key={c}
              type="button"
              className={`avatar-ring-option${frame === c ? " active" : ""}`}
              onClick={() => setFrame(c)}
              aria-pressed={frame === c}
            >
              <Avatar userId={user.id} initials={user.initials} avatarV={user.avatarV} frame={c} size={38} />
              <span className="tiny">{t(`profile.frame.${c}` as UiKey)}</span>
            </button>
          ))}
          {user.avatarRingV && (
            <button
              type="button"
              className={`avatar-ring-option${frame === "custom" ? " active" : ""}`}
              onClick={() => setFrame("custom")}
              aria-pressed={frame === "custom"}
            >
              <Avatar userId={user.id} initials={user.initials} avatarV={user.avatarV} ringV={user.avatarRingV} frame="custom" size={38} />
              <span className="tiny">{t("profile.frame.custom")}</span>
            </button>
          )}
        </div>

        <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
          <label className="btn-pill-accent">
            <span>{ringBusy ? t("common.saving") : t("profile.uploadCustomRing")}</span>
            <input
              type="file"
              accept="image/png,image/webp,image/jpeg"
              style={{ display: "none" }}
              disabled={ringBusy}
              onChange={(e) => {
                uploadRing(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          {user.avatarRingV && (
            <button className="btn small" type="button" disabled={ringBusy} onClick={removeRing}>
              {t("profile.removeCustomRing")}
            </button>
          )}
        </div>
        <p className="tiny" style={{ margin: "4px 0 0" }}>{t("profile.customRingHelp")}</p>
        {ringMsg && <p className="tiny" style={{ color: "#b5471f", margin: "4px 0 0" }}>{ringMsg}</p>}

        <label className="field-label">{t("profile.background")}</label>
        <div className="row wrap" style={{ gap: 6 }}>
          {BACKGROUND_CODES.map((c) => <button key={c} type="button" className={`chip${background === c ? " active" : ""}`} onClick={() => setBackground(c)}>{t(`profile.background.${c}` as UiKey)}</button>)}
        </div>
        <label className="field-label">{t("profile.font")}</label>
        <div className="row wrap" style={{ gap: 6 }}>
          {FONT_CODES.map((c) => <button key={c} type="button" className={`chip${postFont === c ? " active" : ""}`} onClick={() => setPostFont(c)}>{t(`profile.font.${c}` as UiKey)}</button>)}
        </div>
        {saveError && <p className="tiny" style={{ color: "#b5471f", marginTop: 8 }}>{saveError}</p>}
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <Button variant="primary" size="small" onClick={saveProfile} disabled={saving}>{saving ? t("common.saving") : t("common.save")}</Button>
          <Button size="small" onClick={() => setEditing(false)}>{t("common.cancel")}</Button>
        </div>
      </div>

      {(user.roles.includes("creator") || user.roles.includes("watcher") || user.roles.includes("deacon")) && (
        <div className="card row wrap" style={{ gap: 8 }}>
          {user.roles.includes("creator") && <Link href="/creator" className="btn small">{t("profile.openCreator")}</Link>}
          {user.roles.includes("watcher") && <Link href="/mod" className="btn small">{t("profile.openWatcher")}</Link>}
          {!user.roles.includes("watcher") && user.roles.includes("deacon") && (
            <Link href="/mod" className="btn small">{t("profile.openDeacon")}</Link>
          )}
        </div>
      )}

      {(user.badges.includes("verified") || user.badges.includes("answerer")) && <VerifiedPinsCard />}

      <div className="card row wrap" style={{ gap: 18 }}>
        <Stat label={t(pluralKey(myPosts.length, "profile.postsOne", "profile.posts"))} value={listsLoaded ? String(myPosts.length) : "…"} />
        <Stat label={t(pluralKey(myFiles.length, "profile.filesOne", "profile.files"))} value={listsLoaded ? String(myFiles.length) : "…"} />
        <Stat label={t("profile.followers")} value={user.followers.toLocaleString()} />
        <Stat label={t("profile.following")} value={user.following.toLocaleString()} />
      </div>
      <p className="tiny" style={{ marginBottom: 12 }}><Link href="/appeal" style={{ color: "var(--accent-link)" }}>{t("appeal.link")}</Link></p>

      <p className="label" style={{ fontWeight: 500, margin: "18px 0 8px" }}>{t("profile.myFiles")}</p>
      {!listsLoaded ? <p className="muted" role="status">{t("common.loading")}</p> : myFiles.length === 0 && <p className="muted">{t("profile.noFiles")}</p>}
      <div className="board-grid">
      {myFiles.map((f) => (
        <div className="card board-card profile-card" key={f.id}>
          <div className="row wrap card-meta" style={{ gap: 6, marginBottom: 6 }}>
            <AuthorAvatar userId={user.id} name={shownName} initials={user.initials} avatarV={user.avatarV} ringV={user.avatarRingV} frame={user.frame} />
            <span style={{ fontWeight: 500, fontSize: 13 }}>{shownName}</span>
          </div>
          <CardPreview type="file" id={f.id} title={f.title} body={f.description} bodyField="description" words={40} />
          <div className="row between card-foot">
            <p className="tiny" style={{ margin: 0 }}>{t(pluralKey(f.views, "files.viewsOne", "files.views"), { n: f.views.toLocaleString() })} · {t("like.count", { n: (f.likesCount ?? 0).toLocaleString() })}</p>
            <div className="row" style={{ gap: 6, position: "relative", zIndex: 2 }}>
              <Button size="small" onClick={() => setEditingItem({ kind: "file", id: f.id })}>{t("profile.update")}</Button>
              <Button size="small" variant="danger" onClick={() => deleteFile(f.id)}>{t("common.delete")}</Button>
            </div>
          </div>
          <Link href={`/files/${f.id}`} className="card-cover" aria-label={f.title} tabIndex={-1} />
        </div>
      ))}
      </div>

      <p className="label" style={{ fontWeight: 500, margin: "18px 0 8px" }}>{t("profile.myPosts")}</p>
      {!listsLoaded ? <p className="muted" role="status">{t("common.loading")}</p> : myPosts.length === 0 && <p className="muted">{t("profile.noPosts")}</p>}
      <div className="board-grid">
      {myPosts.map((p) => (
        <div className="card board-card profile-card" key={p.id}>
          <div className="row wrap card-meta" style={{ gap: 6, marginBottom: 6 }}>
            {p.board === "buzzora" || p.linkUrl ? <AuthorAvatar logo name="AOEhub" /> : <AuthorAvatar userId={user.id} name={shownName} initials={user.initials} avatarV={user.avatarV} ringV={user.avatarRingV} frame={user.frame} />}
            <span style={{ fontWeight: 500, fontSize: 13 }}>{p.board === "buzzora" || p.linkUrl ? "AOEhub" : shownName}</span>
          </div>
          <CardPreview type="experience-post" id={p.id} title={p.title} body={p.body} words={40} />
          <div className="row between card-foot">
            <p className="tiny" style={{ margin: 0 }}>{t("exp.viewsReplies", { views: p.views.toLocaleString(), replies: p.replyCount })}</p>
            <div className="row" style={{ gap: 6, position: "relative", zIndex: 2 }}>
              <Button size="small" onClick={() => setEditingItem({ kind: "post", id: p.id })}>{t("profile.update")}</Button>
              <Button size="small" variant="danger" onClick={() => deletePost(p.id)}>{t("common.delete")}</Button>
            </div>
          </div>
          <Link href={p.board === "buzzora" ? `/buzzora/${p.id}` : `/experience/${p.id}`} className="card-cover" aria-label={cardParts(p.title, p.body).title || "Post"} tabIndex={-1} />
        </div>
      ))}
      </div>

      <AvatarCropModal
        key={cropFile ? `${cropFile.name}-${cropFile.size}-${cropFile.lastModified}` : "none"}
        file={cropFile}
        busy={pictureBusy}
        onCancel={() => setCropFile(null)}
        onConfirm={(cropped) => uploadPicture(cropped)}
      />

      {editingItem && (
        <EditContentModal
          kind={editingItem.kind}
          id={editingItem.id}
          linksOnly={editingItem.kind === "file" && isLinksOnlyPost(myFiles.find((f) => f.id === editingItem.id)?.assets)}
          onClose={() => setEditingItem(null)}
          onSaved={({ title, text }) => {
            if (editingItem.kind === "file") {
              setMyFiles((files) => files.map((f) => (f.id === editingItem.id ? { ...f, title: title ?? f.title, description: text } : f)));
            } else {
              setMyPosts((posts) => posts.map((p) => (p.id === editingItem.id ? { ...p, title, body: text } : p)));
            }
            setEditingItem(null);
            router.refresh();
            setSavedNotice(true);
            if (savedTimer.current) clearTimeout(savedTimer.current);
            savedTimer.current = setTimeout(() => setSavedNotice(false), 3000);
          }}
        />
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card" style={{ flex: 1, textAlign: "center", padding: 12, marginBottom: 0 }}>
      <div style={{ fontFamily: "var(--font-heading)", fontWeight: 600, fontSize: 18 }}>{value}</div>
      <div className="tiny">{label}</div>
    </div>
  );
}
