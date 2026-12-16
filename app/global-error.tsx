"use client";

import { useEffect } from "react";

const GLOBAL_RELOAD_KEY = "gp_global_chunk_reloaded_at";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const text = `${error?.name ?? ""} ${error?.message ?? ""}`;
    if (/ChunkLoadError|Loading chunk [\w-]+ failed|Failed to fetch dynamically imported module/i.test(text)) {
      try {
        const prev = Number(window.sessionStorage.getItem(GLOBAL_RELOAD_KEY) || "0");
        if (!prev || Date.now() - prev > 15_000) {
          window.sessionStorage.setItem(GLOBAL_RELOAD_KEY, String(Date.now()));
          window.location.reload();
        }
      } catch {
        // Ignore storage restrictions.
      }
    }
  }, [error]);

  return (
    <html lang="zh-Hans" translate="no" className="notranslate">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="google" content="notranslate" />
        <title>GroupProof</title>
      </head>
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#f4f7fe",
          fontFamily: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', sans-serif",
          padding: "24px 16px",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: "420px",
            borderRadius: "16px",
            border: "1px solid #e2e8f0",
            background: "#ffffff",
            padding: "24px",
            textAlign: "center",
          }}
        >
          <h1 style={{ margin: 0, fontSize: "18px", fontWeight: 600, color: "#0f172a" }}>
            GroupProof · Page Load Error
          </h1>
          <p style={{ marginTop: "10px", fontSize: "13px", lineHeight: 1.6, color: "#64748b" }}>
            Something went wrong while loading this page. Please reload to recover. If browser auto-translate is enabled, turning it off is recommended.
          </p>
          <div style={{ marginTop: "18px", display: "flex", gap: "10px", justifyContent: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                borderRadius: "8px",
                border: "none",
                background: "#2563eb",
                color: "#ffffff",
                padding: "8px 16px",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                borderRadius: "8px",
                border: "1px solid #cbd5e1",
                background: "#ffffff",
                color: "#334155",
                padding: "8px 16px",
                fontSize: "13px",
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Reload
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
