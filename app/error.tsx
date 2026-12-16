"use client";

import { useEffect } from "react";
import Link from "next/link";
import { tr } from "@/shared/i18n/tr";

const CHUNK_RELOAD_KEY = "gp_chunk_error_reloaded_at";

function isRecoverableChunkError(error: Error): boolean {
  const text = `${error?.name ?? ""} ${error?.message ?? ""}`;
  return /ChunkLoadError|Loading chunk [\w-]+ failed|Failed to fetch dynamically imported module|Importing a module script failed/i.test(
    text,
  );
}

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (isRecoverableChunkError(error)) {
      try {
        const prev = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || "0");
        if (!prev || Date.now() - prev > 15_000) {
          window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
          window.location.reload();
        }
      } catch {
        // Ignore storage restrictions in private browsing modes.
      }
    }
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f4f7fe] px-4 py-10">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
        <h1 className="text-lg font-semibold text-slate-900">{tr("页面加载遇到异常")}</h1>
        <p className="mt-2 text-xs leading-relaxed text-slate-500">
          {tr("可能是网络波动、版本刚更新或浏览器网页自动翻译引起，点击下方按钮即可恢复。")}
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex items-center justify-center rounded-lg bg-[#2563eb] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1d4ed8]"
          >
            {tr("重试当前页面")}
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            {tr("刷新页面")}
          </button>
          <Link
            href="/home"
            className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            {tr("返回首页")}
          </Link>
        </div>
      </div>
    </div>
  );
}
