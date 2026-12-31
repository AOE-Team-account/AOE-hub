"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { LanguageSelect } from "@/components/ui/LanguageSelect";
import { NotificationRow } from "@/components/layout/NotificationItem";
import { AppearanceMenu } from "@/components/layout/AppearanceMenu";
import { PrimaryTabs } from "@/components/layout/PrimaryTabs";
import { createClient } from "@/lib/supabase/client";
import type { NotificationItem } from "@/lib/types";

type DropdownId = "plus" | "notif" | "avatar" | "appearance" | null;

export function TopBar() {
  const { status, user, signOut, earlyInitials, hydrated } = useAuth();
  const { t } = useLanguage();
  const router = useRouter();
  // The reviewer panels are review-only: no create menu inside them.
  const pathname = usePathname();
  const inPanel = pathname.startsWith("/mod") || pathname.startsWith("/creator");
  const [openDropdown, setOpenDropdown] = useState<DropdownId>(null);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpenDropdown(null);
  }, [pathname]);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpenDropdown(null);
      }
    }
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, []);

  // Keyboard support for the header menus: Escape closes and gives focus back
  // to the button that opened the menu; ArrowDown/ArrowUp move between items.
  useEffect(() => {
    if (!openDropdown || openDropdown === "appearance") return;
    function onKey(e: KeyboardEvent) {
      const root = containerRef.current;
      if (!root) return;
      if (e.key === "Escape") {
        const trigger = root.querySelector<HTMLElement>('[data-menu="' + openDropdown + '"]');
        setOpenDropdown(null);
        trigger?.focus();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const menu = root.querySelector<HTMLElement>('[data-menu-panel="' + openDropdown + '"]');
      if (!menu) return;
      const items = [...menu.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")];
      if (!items.length) return;
      e.preventDefault();
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
      items[next]?.focus();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [openDropdown]);

  function onTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, id: DropdownId) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpenDropdown(id);
      requestAnimationFrame(() => {
        containerRef.current?.querySelector<HTMLElement>('[data-menu-panel="' + id + '"] a[href], [data-menu-panel="' + id + '"] button')?.focus();
      });
    }
  }

  function toggleDropdown(id: DropdownId) {
    setOpenDropdown((cur) => (cur === id ? null : id));
  }

  function onSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && search.trim()) {
      router.push(`/search?q=${encodeURIComponent(search.trim())}`);
    }
  }

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    if (!user) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNotifications([]);
      setUnreadCount(0);
      return;
    }
    let cancelled = false;
    (async () => {
      const supabase = createClient();
      const [{ data }, { count }] = await Promise.all([
        supabase
          .from("notifications")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(20),
        supabase
          .from("notifications")
          .select("id", { count: "exact", head: true })
          .eq("read", false),
      ]);
      if (cancelled) return;
      const list = (data ?? []).map((row) => ({
        id: row.id,
        body: row.body,
        kind: row.kind ?? null,
        data: (row.data && typeof row.data === "object" ? row.data : null) as Record<string, unknown> | null,
        createdAt: row.created_at,
        read: row.read,
      }));
      setNotifications(list);
      // The badge and the panel use the same list: if the panel has nothing to show,
      // the badge stays empty too (it used to show a count from a separate query).
      setUnreadCount(list.length === 0 ? 0 : typeof count === "number" ? count : list.filter((n) => !n.read).length);
    })();
    return () => {
      cancelled = true;
    };
  }, [user, pathname]);

  async function markVisibleNotificationsRead() {
    if (!user || unreadCount === 0) return;
    const unreadIds = notifications.filter((n) => !n.read).map((n) => n.id);
    setUnreadCount(0);
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    const supabase = createClient();
    if (unreadIds.length > 0) {
      await supabase.from("notifications").update({ read: true }).in("id", unreadIds);
    } else {
      await supabase.from("notifications").update({ read: true }).eq("user_id", user.id).eq("read", false);
    }
  }

  return (
    <div className="topbar" role="banner" ref={containerRef}>
      <div className="topbar-inner">
        {/* Guests: "/" is the 3D garden (a plain page, so a plain <a>). Members go to their boards. */}
        {status === "authed" ? (
          <Link href="/experience" className="brand">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/aoe-logo.png" alt="" width="41" height="34" /><span className="brand-word">AOE<span className="brand-hub">hub</span></span>
          </Link>
        ) : (
          <a href="/" className="brand">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/aoe-logo.png" alt="" width="41" height="34" /><span className="brand-word">AOE<span className="brand-hub">hub</span></span>
          </a>
        )}

        <PrimaryTabs />

        <div className="search-wrap">
          <label htmlFor="site-search" className="sr-only">{t("nav.searchPlaceholder")}</label>
          {/* The magnifier is a real button with a name, so screen readers and phones can use it. */}
          <button
            type="button"
            className="search-icon-btn"
            aria-label={t("nav.search")}
            onClick={() => {
              if (search.trim()) router.push("/search?q=" + encodeURIComponent(search.trim()));
              else document.getElementById("site-search")?.focus();
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.3-4.3" />
            </svg>
          </button>
          {/* type="search" + a non-login name + autoComplete off + the password-manager opt-outs, so the browser never fills the member's email here. */}
          <input
            type="search"
            name="site-search"
            id="site-search"
            autoComplete="off"
            data-1p-ignore
            data-lpignore="true"
            aria-label={t("nav.searchPlaceholder")}
            placeholder={t("nav.searchPlaceholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={onSearchKeyDown}
          />
        </div>

        <div className="header-actions">
          {status === "authed" ? (
            <>
              <LanguageSelect style={{ width: "auto", padding: "8px 10px", fontSize: 13 }} />
              <AppearanceMenu open={openDropdown === "appearance"} onOpenChange={(o) => setOpenDropdown(o ? "appearance" : null)} />
              {!inPanel && (
              <div className="plus-wrap">
                <button
                  className="plus-btn"
                  aria-label={t("nav.create")}
                  aria-haspopup="menu"
                  aria-expanded={openDropdown === "plus"}
                  data-menu="plus"
                  onKeyDown={(e) => onTriggerKeyDown(e, "plus")}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleDropdown("plus");
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
                <div className={`dropdown${openDropdown === "plus" ? " open" : ""}`} data-menu-panel="plus">
                  <Link href="/files/new" onClick={() => setOpenDropdown(null)}>
                    {t("nav.uploadFile")}
                  </Link>
                  <Link href="/experience/new" onClick={() => setOpenDropdown(null)}>
                    {t("nav.shareExperience")}
                  </Link>
                  {/* The Creator and Watchers post to the Buzzora Board (the board shows their form). */}
                  {user?.roles.some((r) => r === "creator" || r === "watcher") && (
                    <Link href="/buzzora?new=1" onClick={() => setOpenDropdown(null)}>
                      {t("buzz.new.open")}
                    </Link>
                  )}
                </div>
              </div>
              )}

              <div className="avatar-wrap">
                <button
                  className="icon-btn"
                  aria-haspopup="true"
                  aria-expanded={openDropdown === "notif"}
                  data-menu="notif"
                  onKeyDown={(e) => onTriggerKeyDown(e, "notif")}
                  aria-label={unreadCount > 0 ? t("nav.notificationsUnread", { n: unreadCount }) : t("nav.notifications")}
                  onClick={(e) => {
                    e.stopPropagation();
                    const opening = openDropdown !== "notif";
                    toggleDropdown("notif");
                    if (opening) void markVisibleNotificationsRead();
                  }}
                >
                  <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                    <path d="M13.7 21a2 2 0 0 1-3.4 0" />
                  </svg>
                  {unreadCount > 0 && (
                    <span className="notif-badge" aria-hidden="true">
                      {unreadCount > 99 ? "99+" : unreadCount}
                    </span>
                  )}
                </button>
                <div className={`dropdown${openDropdown === "notif" ? " open" : ""}`} data-menu-panel="notif">
                  {notifications.length === 0 && <div className="notif-item">{t("nav.noNotifications")}</div>}
                  {notifications.map((n, i) => (
                    <div key={n.id}>
                      <NotificationRow n={n} />
                      {i < notifications.length - 1 && <hr />}
                    </div>
                  ))}
                </div>
              </div>

              <div className="avatar-wrap">
                <button
                  className="avatar-btn"
                  aria-label={t("nav.account")}
                  aria-haspopup="menu"
                  aria-expanded={openDropdown === "avatar"}
                  data-menu="avatar"
                  onKeyDown={(e) => onTriggerKeyDown(e, "avatar")}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleDropdown("avatar");
                  }}
                >
                  {user?.initials || earlyInitials}
                </button>
                <div className={`dropdown${openDropdown === "avatar" ? " open" : ""}`} data-menu-panel="avatar">
                  <Link href="/profile" onClick={() => setOpenDropdown(null)}>
                    {t("nav.profile")}
                  </Link>
                  <Link href="/settings" onClick={() => setOpenDropdown(null)}>
                    {t("nav.settings")}
                  </Link>
                  <hr />
                  <button onClick={signOut}>{t("common.signOut")}</button>
                </div>
              </div>
            </>
          ) : !hydrated ? (
            // Still checking the saved sign-in: show a neutral placeholder, not the signed-out buttons,
            // so a signed-in member never sees "Log in / Sign up" flash right after signing in.
            <div className="loggedout-actions" aria-hidden="true" data-auth-pending="true">
              <span style={{ display: "inline-block", width: 150, height: 34, borderRadius: 10, background: "var(--line, #e3e0d8)", opacity: 0.5 }} />
              <span style={{ display: "inline-block", width: 34, height: 34, borderRadius: "50%", background: "var(--line, #e3e0d8)", opacity: 0.5 }} />
            </div>
          ) : (
            <div className="loggedout-actions">
              <LanguageSelect style={{ width: "auto", padding: "8px 10px", fontSize: 13 }} />
              <AppearanceMenu open={openDropdown === "appearance"} onOpenChange={(o) => setOpenDropdown(o ? "appearance" : null)} />
              <button className="btn" onClick={() => router.push("/login")}>
                {t("common.logIn")}
              </button>
              <button className="btn primary" onClick={() => router.push("/signup")}>
                {t("common.signUp")}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
