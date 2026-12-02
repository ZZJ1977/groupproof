"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { useLocale } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, ChevronDown, ExternalLink, GitBranch, HelpCircle, RefreshCw } from "lucide-react";
import { Feedback } from "@/shared/components/common";
import { Button } from "@/shared/components/ui/button";
import { Input } from "@/shared/components/ui/input";
import { tr } from "@/shared/i18n/tr";
import type { components } from "@/packages/domain/api.generated";
import {
  ProjectRequestError,
  githubInstallLink,
  integrationErrorText,
  projectRequest,
} from "@/shared/lib/integration-request";

type Repo = components["schemas"]["GithubRepoDTO"];
type GithubConfig = components["schemas"]["GithubConfigDTO"];
type SyncResult = components["schemas"]["GithubSyncDTO"];

export function GithubRepoBinding({ projectId, userId, canManage }: {
  projectId: string; userId: string; canManage: boolean;
}) {
  const locale = useLocale();
  const intlLocale = locale === "en" ? "en-US" : locale === "zh-Hant" ? "zh-TW" : "zh-CN";
  const base = `/api/v1/a/projects/${projectId}/github`;
  const repos = useQuery({
    queryKey: ["project-integration-repos", userId, projectId],
    queryFn: ({ signal }) => projectRequest<Repo[]>(`${base}/repos`, { signal }),
    gcTime: 0,
    retry: false,
  });
  const githubConfig = useQuery({
    queryKey: ["project-integration-github-config", userId, projectId],
    queryFn: ({ signal }) => projectRequest<GithubConfig>(`${base}/config`, { signal }),
    enabled: Boolean(projectId),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const guideId = useId();
  const [repoUrl, setRepoUrl] = useState("");
  const [showBindForm, setShowBindForm] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [busy, setBusy] = useState<"bind" | "sync" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const entries = repos.isSuccess ? repos.data : null;
  const connected = Boolean(entries && entries.length > 0);
  const errorInstallUrl = failure instanceof ProjectRequestError ? failure.installUrl : undefined;
  const configInstallUrl = githubInstallLink(githubConfig.data?.install_url ?? undefined);
  const serverUnconfigured = githubConfig.isSuccess && !githubConfig.data.configured;
  const writable = canManage && repos.isSuccess;

  async function perform(action: "bind" | "sync") {
    if (!writable || busy) return;
    setBusy(action);
    setFailure(null);
    setNotice(null);
    try {
      if (action === "bind") {
        await projectRequest<Repo>(`${base}/repos`, { method: "POST", body: { repo_url: repoUrl.trim() } });
        setRepoUrl("");
        setShowBindForm(false);
        setNotice("GitHub 仓库已绑定。");
      } else {
        const result = await projectRequest<SyncResult>(`${base}/sync`, { method: "POST" });
        setNotice(tr("同步完成，读取 {0} 个文件、{1} 条提交、{2} 个合并请求和 {3} 次 CI 运行。", { 0: result.files, 1: result.commits ?? 0, 2: result.pulls ?? 0, 3: result.ci_runs ?? 0 }));
      }
      await repos.refetch();
    } catch (error) {
      setFailure(error);
      if (error instanceof ProjectRequestError && [401, 403, 404].includes(error.status)) await repos.refetch();
    } finally {
      setBusy(null);
    }
  }

  const guidePanel = showGuide ? (
    <div
      id={guideId}
      className="space-y-3 rounded-xl border border-slate-200/85 bg-slate-50/80 p-3.5 text-xs text-slate-600"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-200/70 pb-2">
        <div className="flex items-center gap-1.5 font-semibold text-slate-800">
          <BookOpen size={13} className="shrink-0 text-slate-600" aria-hidden="true" />
          <span>GitHub App 安装与绑定指引</span>
        </div>
        <button
          type="button"
          className="text-[11px] font-medium text-slate-500 transition-colors hover:text-slate-800"
          onClick={() => setShowGuide(false)}
        >
          收起
        </button>
      </div>

      <ol className="space-y-3">
        <li className="flex items-start gap-2.5">
          <span
            aria-hidden="true"
            className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-300/90 bg-white font-mono text-[11px] font-semibold text-slate-700"
          >
            1
          </span>
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="font-semibold text-slate-800">安装 GitHub App 并授权仓库</p>
            <p className="leading-relaxed text-slate-600">
              由仓库所有者或组织管理员安装 GroupProof GitHub App，选择「Only select repositories」并勾选本项目仓库（仅申请只读权限：Contents / Metadata / Pull requests / Actions）。
            </p>
            {configInstallUrl ? (
              <div className="pt-0.5">
                <a
                  href={configInstallUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-xs font-medium text-white transition-colors hover:bg-slate-800"
                >
                  <span>前往安装 GitHub App</span>
                  <ExternalLink size={12} className="shrink-0" aria-hidden="true" />
                </a>
              </div>
            ) : serverUnconfigured ? (
              <p className="rounded-lg border border-slate-200/80 bg-white/80 px-2.5 py-1.5 text-[11px] text-slate-500">
                当前环境尚未配置 GitHub App，请联系平台管理员配置。
              </p>
            ) : githubConfig.isSuccess ? (
              <p className="rounded-lg border border-slate-200/80 bg-white/80 px-2.5 py-1.5 text-[11px] text-slate-500">
                当前环境尚未提供一键安装链接，请联系平台管理员确认 GitHub App 安装入口。
              </p>
            ) : null}
          </div>
        </li>

        <li className="flex items-start gap-2.5">
          <span
            aria-hidden="true"
            className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-300/90 bg-white font-mono text-[11px] font-semibold text-slate-700"
          >
            2
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold text-slate-800">粘贴仓库地址并绑定</p>
            <p className="leading-relaxed text-slate-600">
              回到本页，在输入框填写仓库地址（支持 https://github.com/owner/repo 或 owner/repo），由组长点击「绑定仓库」。
            </p>
          </div>
        </li>

        <li className="flex items-start gap-2.5">
          <span
            aria-hidden="true"
            className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-300/90 bg-white font-mono text-[11px] font-semibold text-slate-700"
          >
            3
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold text-slate-800">同步活动与个人归属</p>
            <p className="leading-relaxed text-slate-600">
              点击「同步开发活动」拉取全部分支提交、PR 与 CI 记录；提交信息中附带 #T-001 等任务编号可自动关联对应任务。
            </p>
            <div>
              <Link
                href="/account/security#github-identity"
                className="gp-link inline-flex items-center gap-1 text-xs font-medium"
              >
                前往账号安全关联个人 GitHub 账号
              </Link>
            </div>
          </div>
        </li>
      </ol>
    </div>
  ) : null;

  const bindForm = (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (repoUrl.trim()) void perform("bind");
      }}
    >
      <label className="block text-xs font-semibold text-slate-700" htmlFor="integration-github-repo">
        仓库地址
      </label>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          id="integration-github-repo"
          aria-describedby="integration-github-repo-hint"
          className="h-9 flex-1 rounded-lg border-slate-200/90 text-sm"
          value={repoUrl}
          onChange={(event) => setRepoUrl(event.target.value)}
          placeholder="https://github.com/owner/repo"
          maxLength={400}
          disabled={Boolean(busy)}
        />
        <Button type="submit" className="h-9 shrink-0 rounded-lg px-3.5 text-xs" loading={busy === "bind"} disabled={Boolean(busy) || !repoUrl.trim()}>
          绑定仓库
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p id="integration-github-repo-hint" className="text-[11px] text-slate-500">
          在目标仓库安装 GroupProof GitHub App 后，填写仓库地址即可绑定。
        </p>
        <button
          type="button"
          aria-expanded={showGuide}
          aria-controls={guideId}
          className="gp-link shrink-0 text-[11px] font-medium"
          onClick={() => setShowGuide((open) => !open)}
        >
          {showGuide ? "收起安装指引" : "如何安装 GitHub App？"}
        </button>
      </div>
    </form>
  );

  return (
    <section aria-labelledby="github-binding-title" className="flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200/85 bg-white shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2.5">
        <h3 id="github-binding-title" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <GitBranch size={14} className="text-slate-600" aria-hidden="true" />
          GitHub 仓库
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={showGuide}
            aria-controls={guideId}
            className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors ${
              showGuide
                ? "border-slate-300 bg-slate-100 text-slate-900"
                : "border-slate-200/80 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
            }`}
            onClick={() => setShowGuide((open) => !open)}
          >
            <HelpCircle size={12} aria-hidden="true" />
            <span>安装指引</span>
            <ChevronDown
              size={12}
              aria-hidden="true"
              className={showGuide ? "rotate-180 transition-transform" : "transition-transform"}
            />
          </button>
          {repos.isPending ? (
            <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
              读取中…
            </span>
          ) : connected ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
              {tr("已连接 · {0}", { 0: entries?.length })}
            </span>
          ) : entries?.length === 0 ? (
            <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-500">
              未绑定
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        {repos.isPending && <p role="status" className="text-xs text-slate-500">正在读取仓库绑定…</p>}
        {repos.isError && (
          <Feedback tone="error">
            {integrationErrorText(repos.error, "GitHub", "read")}{" "}
            <button type="button" className="gp-link ml-2" onClick={() => void repos.refetch()}>
              重试读取
            </button>
          </Feedback>
        )}

        {connected && entries && (
          <>
            <ul className="min-w-0 space-y-2">
              {entries.map((repo) => (
                <li
                  key={`${repo.owner}/${repo.repo}`}
                  className="min-w-0 rounded-xl border border-emerald-200/75 bg-emerald-50/35 px-3 py-2.5"
                >
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
                      <a
                        href={`https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`}
                        title={`${repo.owner}/${repo.repo}`}
                        className="gp-link inline-flex min-w-0 items-center gap-1 text-sm font-semibold"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span className="truncate">{repo.owner}/{repo.repo}</span>
                        <ExternalLink size={12} className="shrink-0 opacity-70" aria-hidden="true" />
                      </a>
                    </div>
                    <span className="inline-flex shrink-0 items-center rounded-md border border-slate-200/80 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600">
                      {tr("全部分支（默认 {0}）", { 0: repo.default_branch })}
                    </span>
                  </div>
                  <p className="mt-1 pl-4 text-xs text-slate-500">
                    {repo.last_synced_at
                      ? tr("上次同步 {0}", { 0: new Date(repo.last_synced_at).toLocaleString(intlLocale) })
                      : "尚未同步开发活动"}
                  </p>
                </li>
              ))}
            </ul>

            <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {writable && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5 rounded-lg px-3 text-xs"
                    loading={busy === "sync"}
                    disabled={Boolean(busy)}
                    onClick={() => void perform("sync")}
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    同步开发活动
                  </Button>
                )}
                <Link
                  className="inline-flex h-8 items-center rounded-lg px-2.5 text-xs font-medium text-[var(--gp-action)] transition-colors hover:bg-sky-50"
                  href={`/projects/${projectId}/github`}
                >
                  查看开发活动
                </Link>
              </div>

              {writable && (
                <button
                  type="button"
                  aria-expanded={showBindForm}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200/80 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
                  onClick={() => setShowBindForm((open) => !open)}
                >
                  {showBindForm ? "收起" : "更换 / 添加绑定"}
                  <ChevronDown
                    size={13}
                    aria-hidden="true"
                    className={showBindForm ? "rotate-180 transition-transform" : "transition-transform"}
                  />
                </button>
              )}
            </div>

            {writable && showBindForm && (
              <div className="border-t border-slate-100 pt-3">{bindForm}</div>
            )}
          </>
        )}

        {entries?.length === 0 && (
          <>
            <p className="text-xs text-slate-500">
              项目还没有绑定仓库。同步仓库全部分支的提交、PR 及 CI 活动。
            </p>
            {writable ? (
              <div className="mt-auto">{bindForm}</div>
            ) : (
              <div>
                <button
                  type="button"
                  aria-expanded={showGuide}
                  aria-controls={guideId}
                  className="gp-link text-xs font-medium"
                  onClick={() => setShowGuide((open) => !open)}
                >
                  {showGuide ? "收起安装指引" : "如何安装 GitHub App？"}
                </button>
              </div>
            )}
          </>
        )}

        {guidePanel}

        {!!failure && (
          <Feedback tone="error">
            {integrationErrorText(failure, "GitHub", "write")}{" "}
            {errorInstallUrl && (
              <a href={errorInstallUrl} target="_blank" rel="noopener noreferrer" className="gp-link ml-2">
                打开 GitHub 安装页
              </a>
            )}
          </Feedback>
        )}
        {notice && <Feedback tone="success">{notice}</Feedback>}
      </div>
    </section>
  );
}
