"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { createClient } from "@/lib/supabase/client";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { notificationText } from "@/lib/notifications/text";

interface RoleMessage {
  id: string;
  body: string;
  kind: string | null;
  data: unknown;
}

/** Fired after two-step sign-in is turned on, so waiting invitations become roles and are shown at once. */
export const ROLE_MESSAGES_EVENT = "aoe-role-messages";

const KINDS = ["role-granted", "role-revoked", "role-invite", "two-step-request"];

// An unmissable on-screen message when the Creator gives or removes a role, invites someone to be a Watcher
// or Deacon, or asks them to turn on two-step sign-in. Messages that arrived while the person was signed out
// are shown one after another the next time they sign in; each is marked read when dismissed.
// Shown in the reader's language (notificationText). Any invitation already allowed (two-step sign-in is on)
// is taken up first, so a new Watcher sees "you are now a Watcher" right away.
export function RoleMessageModal() {
  const { user, refreshProfile } = useAuth();
  const { t } = useLanguage();
  const [queue, setQueue] = useState<RoleMessage[]>([]);

  const load = useCallback(async () => {
    const supabase = createClient();
    try {
      const { data: given } = await supabase.rpc("accept_role_invites");
      if (Array.isArray(given) && given.length) await refreshProfile();
    } catch { /* nothing to take up */ }
    const { data } = await supabase
      .from("notifications")
      .select("id, body, kind, data")
      .in("kind", KINDS)
      .eq("read", false)
      .order("created_at", { ascending: true });
    return (data ?? []) as RoleMessage[];
  }, [refreshProfile]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const run = () => load().then((rows) => { if (!cancelled) setQueue(rows); });
    run();
    window.addEventListener(ROLE_MESSAGES_EVENT, run);
    return () => {
      cancelled = true;
      window.removeEventListener(ROLE_MESSAGES_EVENT, run);
    };
    // Only when the signed-in person changes (not on every profile refresh).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const current = queue[0];
  async function dismiss() {
    if (!current) return;
    await createClient().from("notifications").update({ read: true }).eq("id", current.id);
    setQueue((q) => q.slice(1));
  }
  const needsTwoStep = current?.kind === "role-invite" || current?.kind === "two-step-request";

  return (
    <Modal open={Boolean(current)} onClose={dismiss}>
      <p role="heading" aria-level={2} className="title">{t("roleMessage.title")}</p>
      <p className="muted">{current ? notificationText(t, current) ?? current.body : ""}</p>
      <div className="row" style={{ gap: 8 }}>
        {needsTwoStep && (
          <Link href="/security" className="btn primary" onClick={dismiss}>{t("roleMessage.turnOnTwoStep")}</Link>
        )}
        <Button variant={needsTwoStep ? undefined : "primary"} onClick={dismiss}>{t("common.gotIt")}</Button>
      </div>
    </Modal>
  );
}
