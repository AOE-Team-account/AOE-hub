"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";

export function DigestConfirm(p: { token: string; title: string; body: string; button: string; done: string; error: string; working: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  async function go() {
    setState("busy");
    const res = await fetch(`/api/digest/unsubscribe?t=${encodeURIComponent(p.token)}`, { method: "POST" }).catch(() => null);
    setState(res && res.ok ? "done" : "error");
  }
  return (
    <div className="card">
      <p role="heading" aria-level={1} className="title" style={{ marginTop: 0 }}>{p.title}</p>
      {state === "done" ? (
        <p className="muted" role="status">{p.done}</p>
      ) : (
        <>
          <p className="muted">{p.body}</p>
          {state === "error" && <p className="muted" style={{ color: "#b5471f" }}>{p.error}</p>}
          <Button variant="primary" onClick={go} disabled={state === "busy"}>{state === "busy" ? p.working : p.button}</Button>
        </>
      )}
    </div>
  );
}
