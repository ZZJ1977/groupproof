"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { useLocale } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, ChevronDown, HelpCircle, MessageSquare, RefreshCw } from "lucide-react";
import { Feedback } from "@/shared/components/common";
import { Button } from "@/shared/components/ui/button";
import { Input } from "@/shared/components/ui/input";
import { tr } from "@/shared/i18n/tr";
import type { components } from "@/packages/domain/api.generated";
import { ProjectRequestError, integrationErrorText, projectRequest } from "@/shared/lib/integration-request";

type LinkedChat = components["schemas"]["LinkedFeishuChatDTO"];
type AvailableChat = components["schemas"]["FeishuAvailableChatDTO"];
type SyncResult = components["schemas"]["FeishuSyncDTO"];

export function FeishuChatBinding({ projectId, userId, canManage }: {
  projectId: string; userId: string; canManage: boolean;
}) {
  const locale = useLocale();
  const intlLocale = locale === "en" ? "en-US" : locale === "zh-Hant" ? "zh-TW" : "zh-CN";
  const base = `/api/v1/a/projects/${projectId}/feishu`;
  const linked = useQuery({
    queryKey: ["project-integration-chats", userId, projectId],
    queryFn: ({ signal }) => projectRequest<LinkedChat[]>(`${base}/chats`, { signal }),
    gcTime: 0,
    retry: false,
  });
  const guideId = useId();
  const [chatId, setChatId] = useState("");
  const [showBindForm, setShowBindForm] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [busy, setBusy] = useState<"bind" | "sync" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const entries = linked.isSuccess ? linked.data : null;
  const connected = Boolean(entries && entries.length > 0);
  const writable = canManage && linked.isSuccess;
  const formVisible = writable && (showBindForm || entries?.length === 0);
  const availableChats = useQuery({
    queryKey: ["project-integration-feishu-available-chats", userId, projectId],
    queryFn: ({ signal }) => projectRequest<AvailableChat[]>(`${base}/available-chats`, { signal }),
    enabled: writable && (formVisible || connected),
    staleTime: 30_000,
    retry: false,
  });
  const linkedIdSet = new Set((entries ?? []).map((item) => item.chat_id));
  const chatNameById = new Map(
    (availableChats.data ?? [])
      .filter((item) => Boolean(item.name?.trim()))
      .map((item) => [item.chat_id, item.name.trim()]),
  );
  const selectableChats = (availableChats.data ?? []).filter((item) => !linkedIdSet.has(item.chat_id));

  async function perform(action: "bind" | "sync") {
    if (!writable || busy) return;
    setBusy(action);
    setFailure(null);
    setNotice(null);
    try {
      if (action === "bind") {
        const normalizedChatId = chatId.trim();
        if (!normalizedChatId) return;
        await projectRequest(`${base}/chats`, { method: "POST", body: { chat_id: normalizedChatId } });
        setChatId("");
        setShowBindForm(false);
        void linked.refetch();
        const result = await projectRequest<SyncResult>(`${base}/sync`, { method: "POST" });
        setNotice(tr("已接入飞书群并同步 {0} 条消息。", { 0: result.seen }));
      } else if (action === "sync") {
        const result = await projectRequest<SyncResult>(`${base}/sync`, { method: "POST" });
        setNotice(tr("同步完成，读取 {0} 条，新增 {1} 条，更新 {2} 条。", { 0: result.seen, 1: result.created, 2: result.updated }));
      }
    } catch (error) {
      setFailure(error);
      if (error instanceof ProjectRequestError && [401, 403, 404].includes(error.status)) {
        void linked.refetch();
      }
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
          <span>飞书群接入与群聊 ID（oc_...）获取指引</span>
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
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold text-slate-800">将 GroupProof 机器人拉入项目群</p>
            <p className="leading-relaxed text-slate-600">
              在飞书打开项目群，点击右上角「群设置（...）→ 群机器人 → 添加机器人」，搜索并添加 GroupProof 机器人（仅用于只读同步群协作消息与群云文档）。
            </p>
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
            <p className="font-semibold text-slate-800">推荐方式：刷新并直接选择（自动获取 oc_...）</p>
            <p className="leading-relaxed text-slate-600">
              回到本页点击「刷新群列表」，在下拉框中直接选择项目群，系统会自动填入对应的 oc_... 群聊 ID，无需手动查找。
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
            <p className="font-semibold text-slate-800">备选方式：手动获取 oc_... 群聊 ID</p>
            <p className="leading-relaxed text-slate-600">
              由于飞书客户端界面不直接展示 oc_ 开头的 Open API 群 ID，若目标群未出现在下拉列表（例如机器人所在群超过 200 个），可在飞书开放平台 API 调试台调用「获取用户或机器人所在的群列表」（GET /open-apis/im/v1/chats）查询对应群的 chat_id，或联系管理员获取后粘贴至群聊 ID 输入框。
            </p>
          </div>
        </li>

        <li className="flex items-start gap-2.5">
          <span
            aria-hidden="true"
            className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-300/90 bg-white font-mono text-[11px] font-semibold text-slate-700"
          >
            4
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold text-slate-800">接入同步与成员归属</p>
            <p className="leading-relaxed text-slate-600">
              点击「接入并同步」拉取群记录并生成 AI 协作结论；建议成员提前关联飞书身份以便准确识别发言人。
            </p>
            <div>
              <Link
                href="/account#feishu-account"
                className="gp-link inline-flex items-center gap-1 text-xs font-medium"
              >
                前往个人账号设置关联飞书身份
              </Link>
            </div>
          </div>
        </li>
      </ol>
    </div>
  ) : null;

  const bindForm = (
    <form
      className="space-y-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (chatId.trim()) void perform("bind");
      }}
    >
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {selectableChats.length > 0 ? (
            <label className="block text-xs font-semibold text-slate-700" htmlFor="integration-feishu-chat-select">
              从机器人所在群快速选择（自动填入 oc_...）
            </label>
          ) : (
            <p className="text-xs font-semibold text-slate-700">
              从机器人所在群快速选择（自动填入 oc_...）
            </p>
          )}
          <button
            type="button"
            disabled={Boolean(busy) || availableChats.isFetching}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200/80 bg-white px-2 text-[11px] font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
            onClick={() => void availableChats.refetch()}
          >
            <RefreshCw
              size={11}
              aria-hidden="true"
              className={availableChats.isFetching ? "animate-spin" : undefined}
            />
            <span>刷新群列表</span>
          </button>
        </div>

        {selectableChats.length > 0 ? (
          <select
            id="integration-feishu-chat-select"
            className="h-9 w-full rounded-lg border border-slate-200/90 bg-white px-2.5 text-sm text-slate-900 outline-none transition-colors focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15 disabled:bg-slate-50"
            value={selectableChats.some((c) => c.chat_id === chatId) ? chatId : ""}
            disabled={Boolean(busy)}
            onChange={(event) => {
              if (event.target.value) setChatId(event.target.value);
            }}
          >
            <option value="">{tr("选择已拉入机器人的飞书群（或下方手填）")}</option>
            {selectableChats.map((chat) => (
              <option key={chat.chat_id} value={chat.chat_id}>
                {chat.name ? `${chat.name} (${chat.chat_id})` : chat.chat_id}
              </option>
            ))}
          </select>
        ) : availableChats.isPending ? (
          <p role="status" className="rounded-lg border border-slate-200/75 bg-slate-50/70 px-3 py-2 text-xs text-slate-500">
            正在读取机器人所在群列表…
          </p>
        ) : availableChats.isError ? (
          <p className="rounded-lg border border-slate-200/75 bg-slate-50/70 px-3 py-2 text-xs text-slate-500">
            暂无法读取机器人所在群列表，可点击「刷新群列表」重试，或直接手动填写下方群聊 ID。
          </p>
        ) : (
          <p className="rounded-lg border border-slate-200/75 bg-slate-50/70 px-3 py-2 text-xs text-slate-600">
            暂未检测到机器人所在的新群聊。请先按下方指引将 GroupProof 机器人拉入目标群，再点击「刷新群列表」。
          </p>
        )}
      </div>

      <label className="block text-xs font-semibold text-slate-700" htmlFor="integration-feishu-chat">
        飞书群聊 ID
      </label>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          id="integration-feishu-chat"
          aria-describedby="integration-feishu-chat-hint"
          className="h-9 flex-1 rounded-lg border-slate-200/90 text-sm"
          value={chatId}
          onChange={(event) => setChatId(event.target.value)}
          placeholder="oc_..."
          autoComplete="off"
          disabled={Boolean(busy)}
        />
        <Button type="submit" className="h-9 shrink-0 rounded-lg px-3.5 text-xs" loading={busy === "bind"} disabled={Boolean(busy) || !chatId.trim()}>
          接入并同步
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p id="integration-feishu-chat-hint" className="text-[11px] text-slate-500">
          {selectableChats.length > 0
            ? tr("可直接从上方列表选择已拉入机器人的群聊，或手动填写以 oc_ 开头的群聊 ID；平台凭证由后台统一管理。")
            : "将 GroupProof 机器人拉入目标群后填写以 oc_ 开头的群聊 ID；平台凭证由后台统一管理。"}
        </p>
        <button
          type="button"
          aria-expanded={showGuide}
          aria-controls={guideId}
          className="gp-link shrink-0 text-[11px] font-medium"
          onClick={() => setShowGuide((open) => !open)}
        >
          {showGuide ? "收起获取指引" : "如何获取飞书群 ID？"}
        </button>
      </div>
    </form>
  );

  return (
    <section aria-labelledby="feishu-binding-title" className="flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200/85 bg-white shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2.5">
        <h3 id="feishu-binding-title" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <MessageSquare size={14} className="text-slate-600" aria-hidden="true" />
          飞书群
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
            <span>获取群 ID 指引</span>
            <ChevronDown
              size={12}
              aria-hidden="true"
              className={showGuide ? "rotate-180 transition-transform" : "transition-transform"}
            />
          </button>
          {linked.isPending ? (
            <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
              读取中…
            </span>
          ) : connected ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
              {tr("已接入 · {0}", { 0: entries?.length })}
            </span>
          ) : entries?.length === 0 ? (
            <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-500">
              未接入
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        {linked.isPending && <p role="status" className="text-xs text-slate-500">正在读取飞书群绑定…</p>}
        {linked.isError && (
          <Feedback tone="error">
            {integrationErrorText(linked.error, "飞书", "read")}{" "}
            <button type="button" className="gp-link ml-2" onClick={() => void linked.refetch()}>
              重试读取
            </button>
          </Feedback>
        )}

        {connected && entries && (
          <>
            <ul className="min-w-0 space-y-2">
              {entries.map((chat) => {
                const chatName = chatNameById.get(chat.chat_id);
                return (
                  <li
                    key={chat.chat_id}
                    className="min-w-0 rounded-xl border border-emerald-200/75 bg-emerald-50/35 px-3 py-2.5"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
                      {chatName ? (
                        <>
                          <p title={chatName} className="min-w-0 truncate text-sm font-semibold text-slate-900">
                            {chatName}
                          </p>
                          <span
                            title={chat.chat_id}
                            className="max-w-full truncate rounded border border-slate-200/80 bg-white/90 px-1.5 py-0.5 font-mono text-[11px] text-slate-500"
                          >
                            {chat.chat_id}
                          </span>
                        </>
                      ) : (
                        <p
                          title={chat.chat_id}
                          className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900"
                        >
                          {tr("群 {0}", { 0: chat.chat_id })}
                        </p>
                      )}
                    </div>
                    <p className="mt-1 pl-4 text-xs text-slate-500">
                      {chat.linked_at
                        ? tr("接入时间 {0}", { 0: new Date(chat.linked_at).toLocaleString(intlLocale) })
                        : "已连接项目群协作消息同步"}
                    </p>
                  </li>
                );
              })}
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
                    同步协作记录
                  </Button>
                )}
                <Link
                  className="inline-flex h-8 items-center rounded-lg px-2.5 text-xs font-medium text-[var(--gp-action)] transition-colors hover:bg-sky-50"
                  href={`/projects/${projectId}/collaboration`}
                >
                  查看协作记录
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
            <p className="text-xs text-slate-500">项目还没有绑定飞书群。同步项目群中的协作消息。</p>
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
                  {showGuide ? "收起获取指引" : "如何获取飞书群 ID？"}
                </button>
              </div>
            )}
          </>
        )}

        {guidePanel}

        {!!failure && <Feedback tone="error">{integrationErrorText(failure, "飞书", "write")}</Feedback>}
        {notice && <Feedback tone="success">{notice}</Feedback>}
      </div>
    </section>
  );
}
