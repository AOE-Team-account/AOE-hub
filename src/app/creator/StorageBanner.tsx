"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { formatBytes } from "@/lib/format";

// A warning at the very top of the Creator panel when the main storage has passed 8 GB.
export function StorageBanner() {
  const { t } = useLanguage();
  const [bytes, setBytes] = useState<number | null>(null);
  const [b2Bytes, setB2Bytes] = useState<number | null>(null);
  useEffect(() => {
    fetch("/api/creator/storage")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.state && d.state.bytes >= 8e9) setBytes(d.state.bytes);
        if (d?.b2?.state && d.b2.state.bytes >= 80e9) setB2Bytes(d.b2.state.bytes);
      })
      .catch(() => undefined);
  }, []);
  return (
    <>
      {bytes !== null && (
        <p className="policy-note" style={{ borderLeftColor: bytes >= 10e9 ? "#b5471f" : "#c98a1a", marginBottom: 12 }}>
          <strong>{t("creator.storage.banner", { used: formatBytes(bytes) })}</strong>
        </p>
      )}
      {b2Bytes !== null && (
        <p className="policy-note" style={{ borderLeftColor: b2Bytes >= 100e9 ? "#b5471f" : "#c98a1a", marginBottom: 12 }}>
          <strong>{t("creator.storage.b2Banner", { used: formatBytes(b2Bytes) })}</strong>
        </p>
      )}
    </>
  );
}
