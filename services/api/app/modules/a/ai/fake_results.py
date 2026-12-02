"""固定假结果（AI_PROVIDER=fake）。只依赖输入内容，同样的输入得到同样的输出。"""

from __future__ import annotations

from typing import Any

from app.modules.a.ai.schemas import normalize_locale


def _quote(text: str) -> str:
    text = " ".join(text.split())
    return text[:120]


def extract_requirements(payload: dict[str, Any]) -> dict:
    loc = normalize_locale(payload.get("locale"))
    is_en = loc == "en"
    is_hant = loc == "zh-Hant"
    mod_name = "Sample Module" if is_en else "範例模組" if is_hant else "示例模块"
    mod_desc = (
        "Placeholder result; replaced once real AI is connected."
        if is_en
        else "固定假結果，接入真實 AI 後替換"
        if is_hant
        else "固定假结果，接入真实 AI 后替换"
    )
    requirements = []
    citations = []
    for document in payload["documents"]:
        segment = document["segments"][0]
        citation = {
            "source_id": document["source_id"],
            "segment_id": segment["segment_id"],
            "quote": _quote(segment["text"]),
        }
        citations.append(citation)
        req_title = (
            f"[Sample] Requirement from {document['title']}"
            if is_en
            else f"【範例】{document['title']} 中的需求"
            if is_hant
            else f"【示例】{document['title']} 中的需求"
        )
        requirements.append(
            {
                "title": req_title,
                "description": _quote(segment["text"]),
                "module": mod_name,
                "sources": [citation],
            }
        )
    conflicts = []
    if len(citations) >= 2:
        conflict_desc = (
            "[Sample] Two documents may describe the same feature inconsistently"
            if is_en
            else "【範例】兩份資料對同一功能的描述可能不一致"
            if is_hant
            else "【示例】两份资料对同一功能的描述可能不一致"
        )
        conflicts.append({"description": conflict_desc, "sources": citations[:2]})
    return {
        "modules": [{"name": mod_name, "description": mod_desc}],
        "requirements": requirements,
        "conflicts": conflicts,
    }


def suggest_tasks(payload: dict[str, Any]) -> dict:
    loc = normalize_locale(payload.get("locale"))
    is_en = loc == "en"
    is_hant = loc == "zh-Hant"
    covered = {rid for task in payload.get("tasks", []) for rid in task["requirement_ids"]}
    uncovered = [r for r in payload["requirements"] if r["id"] not in covered]
    return {
        "uncovered_requirement_ids": [r["id"] for r in uncovered],
        "suggestions": [
            {
                "requirement_id": r["id"],
                "title": (
                    f"[Sample] Implement: {r['title']}"
                    if is_en
                    else f"【範例】實作：{r['title']}"
                    if is_hant
                    else f"【示例】实现：{r['title']}"
                ),
                "description": (
                    "Placeholder result; replaced once real AI is connected."
                    if is_en
                    else "固定假結果，接入真實 AI 後替換"
                    if is_hant
                    else "固定假结果，接入真实 AI 后替换"
                ),
                "acceptance_criteria": [
                    f"{r['title']} works end-to-end in the UI and passes demo review"
                    if is_en
                    else f"{r['title']} 可以在頁面上完成並通過展示驗收"
                    if is_hant
                    else f"{r['title']} 可以在页面上完成并通过演示"
                ],
            }
            for r in uncovered
        ],
    }


def match_evidence(payload: dict[str, Any]) -> dict:
    loc = normalize_locale(payload.get("locale"))
    is_en = loc == "en"
    is_hant = loc == "zh-Hant"
    evidence = payload["evidence"]
    reason = (
        "[Sample] Placeholder result: evidence-to-criterion alignment requires human confirmation."
        if is_en
        else "【範例】固定假結果：證據與標準的匹配需要人工確認"
        if is_hant
        else "【示例】固定假结果：证据与标准的匹配需要人工确认"
    )
    missing_text = (
        "No evidence has been submitted yet"
        if is_en
        else "尚未提交任何證據"
        if is_hant
        else "没有提交任何证据"
    )
    return {
        "criterion_id": payload["criterion"]["id"],
        "verdict": "partial" if evidence else "insufficient",
        "confidence": 0.5 if evidence else 0.0,
        "matched_evidence_ids": [item["id"] for item in evidence[:3]],
        "reasons": [reason],
        "missing": [] if evidence else [missing_text],
    }


def explain_risk(payload: dict[str, Any]) -> dict:
    loc = normalize_locale(payload.get("locale"))
    is_en = loc == "en"
    is_hant = loc == "zh-Hant"
    overdue = [task for task in payload["tasks"] if task.get("overdue")]
    severities = {risk["severity"] for risk in payload["risks"]}
    level = (
        "high"
        if "high" in severities or len(overdue) >= 3
        else ("medium" if overdue or "medium" in severities else "low")
    )
    if is_en:
        summary = (
            f"[Sample] {len(overdue)} overdue task(s) and {len(payload['risks'])} active risk(s)"
        )
        explanation = (
            "Placeholder estimate based on overdue task count and risk severity; "
            "replaced once real AI is connected."
        )
        suggestions = [
            "Prioritize resolving overdue tasks",
            "Confirm owners and target dates in the next team standup",
        ]
    elif is_hant:
        summary = f"【範例】{len(overdue)} 個任務逾期，{len(payload['risks'])} 條風險記錄"
        explanation = "固定假結果：根據逾期任務數量和風險等級粗略估計，接入真實 AI 後替換。"
        suggestions = ["優先處理逾期任務", "在組會上確認負責人與截止時間"]
    else:
        summary = f"【示例】{len(overdue)} 个任务逾期，{len(payload['risks'])} 条风险记录"
        explanation = "固定假结果：根据逾期任务数量和风险等级粗略估计，接入真实 AI 后替换。"
        suggestions = ["优先处理逾期任务", "在组会上确认负责人和截止时间"]
    return {
        "level": level,
        "summary": summary,
        "explanation": explanation,
        "suggestions": suggestions,
    }


def analyze_implementation(payload: dict[str, Any]) -> dict:
    loc = normalize_locale(payload.get("locale"))
    is_en = loc == "en"
    is_hant = loc == "zh-Hant"
    reason = (
        "[Sample] Placeholder result: code implementation analysis requires real AI."
        if is_en
        else "【範例】固定假結果：接入真實 AI 後才會分析程式碼"
        if is_hant
        else "【示例】固定假结果：接入真实 AI 后才会分析代码"
    )
    return {
        "findings": [
            {
                "requirement_id": requirement["id"],
                "status": "unclear",
                "confidence": 0.0,
                "reasons": [reason],
                "evidence": [],
                "missing": [],
            }
            for requirement in payload["requirements"]
        ]
    }


def summarize_activity(payload: dict[str, Any]) -> dict:
    loc = normalize_locale(payload.get("locale"))
    is_en = loc == "en"
    is_hant = loc == "zh-Hant"
    default_title = "This commit" if is_en else "這次提交" if is_hant else "这次提交"
    title = str(payload.get("title") or default_title)
    body = " ".join(str(payload.get("body") or "").split())
    files = payload.get("files") or []
    file_names = ", ".join(str(item.get("path")) for item in files[:4] if item.get("path"))
    if is_en:
        fallback_impl = (
            f"Modified {file_names}."
            if file_names
            else "The commit message does not provide enough implementation details."
        )
        missing_ctx = ["Commit description does not state impact scope or verification results."]
    elif is_hant:
        fallback_impl = (
            f"修改了 {file_names}。" if file_names else "提交說明沒有提供足夠的實作細節。"
        )
        missing_ctx = ["提交正文沒有說明影響範圍或驗證結果"]
    else:
        fallback_impl = (
            f"修改了 {file_names}。" if file_names else "提交说明没有提供足够的实现细节。"
        )
        missing_ctx = ["提交正文没有说明影响范围或验证结果"]
    implementation = body[:560] or fallback_impl
    file_path = next(
        (str(item.get("path")) for item in files if isinstance(item, dict) and item.get("path")),
        "",
    )
    if not body and file_path:
        evidence = {"source": "files", "quote": file_path[:120]}
    elif body:
        evidence = {"source": "body", "quote": body[:120]}
    else:
        evidence = {"source": "title", "quote": title[:120]}
    return {
        "headline": title[:240],
        "implementation": implementation,
        "impact": None,
        "verification": [],
        "risks": [],
        "evidence": [evidence],
        "confidence": 0.5 if body else 0.2,
        "insufficient_context": [] if body else missing_ctx,
    }


def generate_project_blueprint(payload: dict[str, Any]) -> dict:
    loc = normalize_locale(payload.get("locale"))
    is_en = loc == "en"
    is_hant = loc == "zh-Hant"
    docs = payload.get("documents") or []
    members = payload.get("members") or []
    first_doc = docs[0] if docs else {}
    first_member_id = members[0]["id"] if members else None
    quote = _quote(
        str(
            first_doc.get("text")
            or ("Sample project division document" if is_en else "示例分工计划文档")
        )
    )
    if is_en:
        mod_name = "Core Feature Module"
        mod_desc = (
            "Auto-summarized module from project documents "
            "(placeholder; replaced once real AI is connected)."
        )
        req_title = f"[Sample] {first_doc.get('title') or 'Project Document'} Core Implementation"
        ms_title = "Phase 1: Core Feature Delivery"
        ms_desc = "Complete phase requirement implementation, code commits, and acceptance prep."
        ms_delivs = [
            "Core feature code committed and linked to tasks",
            "Phase acceptance criteria verified",
        ]
        task_title = f"Implement: {req_title}"[:240]
        task_crit = ["Core UI and backend APIs integrated with verified code commits"]
        in_scope = "Covers all core modules and deliverables defined in uploaded documents."
        out_of_scope = "Extended capabilities not specified in project documents."
    elif is_hant:
        mod_name = "核心功能模組"
        mod_desc = "根據專案資料自動歸納的功能模組（範例結果，接入真實 AI 後替換）。"
        req_title = f"【範例】{first_doc.get('title') or '專案資料'} 核心功能實作"
        ms_title = "第 1 階段：核心功能交付"
        ms_desc = "完成階段需求實作、程式碼提交與驗收準備。"
        ms_delivs = ["核心功能程式碼提交並關聯任務", "完成階段驗收標準核驗"]
        task_title = f"實作：{req_title}"[:240]
        task_crit = ["核心頁面與後端介面聯調通過並有真實程式碼提交記錄"]
        in_scope = "覆蓋上傳資料中的全部核心模組與交付需求。"
        out_of_scope = "未在資料中約定的擴展能力。"
    else:
        mod_name = "核心功能模块"
        mod_desc = "根据项目资料自动归纳的功能模块（示例结果，接入真实 AI 后替换）。"
        req_title = f"【示例】{first_doc.get('title') or '项目资料'} 核心功能实现"
        ms_title = "第 1 阶段：核心功能交付"
        ms_desc = "完成阶段需求实现、代码提交与验收准备。"
        ms_delivs = ["核心功能代码提交并关联任务", "完成阶段验收标准核验"]
        task_title = f"实现：{req_title}"[:240]
        task_crit = ["核心页面与后端接口联调通过并有真实代码提交记录"]
        in_scope = "覆盖上传资料中的全部核心模块与交付需求。"
        out_of_scope = "未在资料中约定的扩展能力。"
    return {
        "modules": [
            {
                "name": mod_name,
                "description": mod_desc,
                "owner_id": first_member_id,
            }
        ],
        "requirements": [
            {
                "title": req_title[:240],
                "description": quote,
                "module": mod_name,
                "priority": "high",
                "material_id": first_doc.get("material_id"),
                "quote": quote,
            }
        ],
        "milestones": [
            {
                "title": ms_title,
                "description": ms_desc,
                "deadline": payload.get("end_date") or "2026-12-03",
                "deliverables": ms_delivs,
            }
        ],
        "tasks": [
            {
                "title": task_title,
                "description": quote,
                "module": mod_name,
                "requirement_titles": [req_title[:240]],
                "milestone_titles": [ms_title],
                "assignee_ids": [first_member_id] if first_member_id else [],
                "priority": "high",
                "weight": 100,
                "acceptance_criteria": task_crit,
            }
        ],
        "in_scope": in_scope,
        "out_of_scope": out_of_scope,
    }


def analyze_feishu_collaboration(payload: dict[str, Any]) -> dict:
    messages = payload.get("messages") or []
    tasks = payload.get("tasks") or []
    locale = str(payload.get("locale") or "zh-Hans")
    is_en = locale == "en"
    is_hant = locale == "zh-Hant"

    if not messages:
        empty_overview = (
            "No Feishu group chat messages are currently available to analyze."
            if is_en
            else "目前暫無可分析的飛書群聊訊息。"
            if is_hant
            else "当前暂无可分析的飞书群聊消息。"
        )
        return {
            "overview": empty_overview,
            "items": [],
        }

    confirm_tokens = (
        "收到",
        "ok",
        "可以",
        "没问题",
        "沒問題",
        "同意",
        "确认",
        "確認",
        "行",
        "好的",
        "agreed",
        "lgtm",
        "looks good",
        "confirmed",
    )
    division_tokens = (
        "分工",
        "计划",
        "計畫",
        "方案",
        "安排",
        "排期",
        "division",
        "plan",
        "assignment",
        "schedule",
    )

    items: list[dict[str, Any]] = []
    used_ids: set[str] = set()

    for idx, msg in enumerate(messages):
        text_lower = str(msg.get("text") or "").lower()
        if any(tok in text_lower for tok in division_tokens):
            thread_msgs = [msg]
            senders = {msg.get("sender_label")}
            for follow in messages[idx + 1 : idx + 12]:
                ftext = str(follow.get("text") or "").lower()
                if any(tok in ftext for tok in confirm_tokens):
                    thread_msgs.append(follow)
                    senders.add(follow.get("sender_label"))
            ids = [m["id"] for m in thread_msgs]
            used_ids.update(ids)
            confirmed_n = len(senders)
            member_count = int(payload.get("member_count") or 1)
            done = confirmed_n >= min(member_count, 2) and len(thread_msgs) >= 2
            quote = _quote(msg.get("text", ""))
            if is_en:
                title = (
                    "Team Division Plan Confirmed"
                    if done
                    else "Team Division Plan Discussion In Progress"
                )
                summary = (
                    f'After sharing division details "{quote}", '
                    f"{confirmed_n} team members participated and confirmed."
                )
                basis = (
                    f"Detected {len(thread_msgs) - 1} confirmation replies "
                    f"(e.g., OK / acknowledged) following the initiating message."
                )
            elif is_hant:
                title = "團隊分工方案已完成確認" if done else "團隊分工方案討論推進中"
                summary = f"群內發送分工相關內容「{quote}」後，共有 {confirmed_n} 位成員參與確認。"
                basis = f"發起訊息後共偵測到 {len(thread_msgs) - 1} 條確認回覆（收到/OK/可以等）。"
            else:
                title = "团队分工方案已完成确认" if done else "团队分工方案讨论推进中"
                summary = f"群内发送分工相关内容「{quote}」后，共有 {confirmed_n} 位成员参与确认。"
                basis = f"发起消息后共检测到 {len(thread_msgs) - 1} 条确认回复（收到/OK/可以等）。"
            items.append(
                {
                    "title": title,
                    "category": "division_confirm",
                    "status": "completed" if done else "in_progress",
                    "summary": summary,
                    "judgment_basis": basis,
                    "task_codes": [tasks[0]["code"]] if tasks else [],
                    "confirmed_count": confirmed_n,
                    "message_ids": ids,
                    "confidence": 0.9 if done else 0.72,
                }
            )
            break

    remaining = [m for m in messages if m["id"] not in used_ids]
    if remaining and not items:
        sample = remaining[: min(5, len(remaining))]
        senders = {m.get("sender_label") for m in sample}
        project_name = payload.get("project_name") or (
            "Project" if is_en else "專案" if is_hant else "项目"
        )
        first_quote = _quote(sample[0].get("text", ""))
        if is_en:
            title = f"[Sample] Collaboration Progress Summary: {project_name}"
            summary = (
                f'Synthesized {len(sample)} group chat messages starting with "{first_quote}".'
            )
            basis = "Placeholder result; real AI will extract semantic conclusions automatically."
        elif is_hant:
            title = f"【範例】群聊協作進展彙總：{project_name}"
            summary = f"彙總 {len(sample)} 條群內討論，首條內容為「{first_quote}」。"
            basis = "固定假結果，接入真實 AI 後按語意自動提煉。"
        else:
            title = f"【示例】群聊协作进展汇总：{project_name}"
            summary = f"汇总 {len(sample)} 条群内讨论，首条内容为「{first_quote}」。"
            basis = "固定假结果，接入真实 AI 后按语义自动提炼。"
        items.append(
            {
                "title": title,
                "category": "task_progress",
                "status": "in_progress",
                "summary": summary,
                "judgment_basis": basis,
                "task_codes": [tasks[0]["code"]] if tasks else [],
                "confirmed_count": len(senders),
                "message_ids": [m["id"] for m in sample],
                "confidence": 0.75,
            }
        )

    if is_en:
        overview = (
            f"Analyzed {len(messages)} substantive group messages and identified "
            f"{len(items)} collaboration insights (human review required)."
        )
    elif is_hant:
        overview = (
            f"共分析 {len(messages)} 條有效群聊訊息，識別出 {len(items)} 條協作結論（需人工確認）。"
        )
    else:
        overview = (
            f"共分析 {len(messages)} 条有效群聊消息，识别出 {len(items)} 条协作结论（需人工确认）。"
        )

    return {
        "overview": overview,
        "items": items,
    }


_TRIVIAL_PREFIXES = ("style:", "style(", "format:", "format(", "chore: format", "chore: lint")


def _commit_domain_key(commit: dict[str, Any]) -> str:
    files = commit.get("files") or []
    for raw_path in files:
        path = str(raw_path or "").strip().strip("/")
        if not path:
            continue
        parts = [p for p in path.split("/") if p]
        dir_parts = parts[:-1] if len(parts) > 1 else parts
        if len(dir_parts) >= 3 and dir_parts[0] in {"services", "apps", "packages", "src"}:
            return "/".join(dir_parts[:3])
        if len(dir_parts) >= 2:
            return "/".join(dir_parts[:2])
        return dir_parts[0]
    title = str(commit.get("title") or "").strip().lower()
    if ":" in title:
        prefix = title.split(":", 1)[0].strip()
        if prefix:
            return prefix[:40]
    return "general"


def discover_tasks_from_code(payload: dict[str, Any]) -> dict:
    loc = normalize_locale(payload.get("locale"))
    is_en = loc == "en"
    is_hant = loc == "zh-Hant"
    commits = payload.get("unmatched_commits") or []
    modules = payload.get("modules") or []
    existing_tasks = payload.get("existing_tasks") or []
    members = payload.get("members") or []
    member_ids = {str(m["id"]) for m in members if m.get("id")}
    default_module_id = str(modules[0]["id"]) if modules else None

    grouped: dict[str, list[dict[str, Any]]] = {}
    for commit in commits:
        title = str(commit.get("title") or "").strip()
        title_lower = title.lower()
        eff_lines = int(commit.get("effective_lines") or 0)
        files = commit.get("files") or []
        if any(title_lower.startswith(p) for p in _TRIVIAL_PREFIXES) and eff_lines < 30:
            continue
        if eff_lines < 5 and not files:
            continue
        key = _commit_domain_key(commit)
        grouped.setdefault(key, []).append(commit)

    suggestions: list[dict[str, Any]] = []
    for domain, items in list(grouped.items())[:6]:
        commit_ids = [str(c["id"]) for c in items if c.get("id")]
        if not commit_ids:
            continue
        total_lines = sum(int(c.get("effective_lines") or 0) for c in items)
        assignees: list[str] = []
        for c in items:
            uid = str(c.get("author_user_id") or "")
            if uid and uid in member_ids and uid not in assignees:
                assignees.append(uid)
        if not assignees and members:
            assignees = [str(members[0]["id"])]

        first_title = str(items[0].get("ai_headline") or items[0].get("title") or domain).strip()
        for prefix in ("feat:", "fix:", "chore:", "refactor:"):
            if first_title.lower().startswith(prefix):
                first_title = first_title[len(prefix) :].strip()
        if first_title.lower().startswith("feat(") and "):" in first_title:
            first_title = first_title.split("):", 1)[1].strip()

        # Check whether domain tokens overlap strongly with an existing task for merge/subtask.
        domain_tokens = {
            tok
            for tok in domain.lower().replace("/", " ").replace("_", " ").split()
            if len(tok) > 2
        }
        matched_parent: dict[str, Any] | None = None
        for task in existing_tasks:
            t_blob = f"{task.get('title') or ''} {task.get('description') or ''}".lower()
            if domain_tokens and any(tok in t_blob for tok in domain_tokens):
                matched_parent = task
                break

        action_type = "new_top_level"
        suggested_parent_id = None
        suggested_module_id = default_module_id
        if matched_parent is not None and matched_parent.get("parent_task_id") is None:
            action_type = "new_subtask"
            suggested_parent_id = str(matched_parent["id"])
            suggested_module_id = (
                str(matched_parent.get("module_id") or default_module_id or "") or None
            )

        weight = (
            2 if total_lines < 80 else (3 if total_lines < 220 else (4 if total_lines < 500 else 5))
        )
        sample_files = []
        for c in items:
            for f in c.get("files") or []:
                if f not in sample_files:
                    sample_files.append(str(f))
        sep = ", " if is_en else "、"
        files_desc = sep.join(sample_files[:5]) or domain
        if is_en:
            title = (first_title or f"Supplemental implementation in {domain}")[:180]
            description = (
                f"Code-discovered supplemental task synthesized from {len(items)} unmatched "
                f"commit(s) (~{total_lines} effective lines across {files_desc})."
            )[:2800]
            criteria = [
                (
                    f'Core implementation of "{title[:60]}" is complete '
                    "and compatible with existing flows"
                ),
                (
                    "Unit tests or runtime verification records pass team manual review "
                    f"(ref: {files_desc[:120]})"
                ),
            ]
            rationale = (
                f"Detected {len(items)} substantive unmatched commit(s) "
                f"concentrated in `{domain}`; "
                + (
                    "recommended as a subtask under the matching parent task."
                    if action_type == "new_subtask"
                    else "recommended as a new top-level supplemental task."
                )
            )
        elif is_hant:
            title = (first_title or f"補錄 {domain} 功能實作")[:180]
            description = (
                f"基於 {len(items)} 條未歸屬程式碼提交（共約 {total_lines} 行有效變更，"
                f"涉及 {files_desc}）歸納的演進增補任務草案。"
            )[:2800]
            criteria = [
                f"「{title[:60]}」核心程式碼邏輯完整落地並與現有流程相容",
                f"補充對應單元測試或執行驗證記錄並經團隊人工驗收確認（參考檔案：{files_desc[:120]}）",
            ]
            rationale = (
                f"偵測到 {len(items)} 條集中在 `{domain}` 目錄的實質程式碼提交未歸屬任務，"
                + (
                    "建議拆分為子任務補錄。"
                    if action_type == "new_subtask"
                    else "建議新增頂層增補任務。"
                )
            )
        else:
            title = (first_title or f"补录 {domain} 功能实现")[:180]
            description = (
                f"基于 {len(items)} 条未归属代码提交（共约 {total_lines} 行有效变更，"
                f"涉及 {files_desc}）归纳的演进增补任务草案。"
            )[:2800]
            criteria = [
                f"「{title[:60]}」核心代码逻辑完整落地并与现有流程兼容",
                f"补充对应单元测试或运行验证记录并经团队人工验收确认（参考文件：{files_desc[:120]}）",
            ]
            rationale = (
                f"检测到 {len(items)} 条集中在 `{domain}` 目录的实质代码提交未归属任务，"
                + (
                    "建议拆分为子任务补录。"
                    if action_type == "new_subtask"
                    else "建议新增顶层增补任务。"
                )
            )
        suggestions.append(
            {
                "action_type": action_type,
                "title": title,
                "description": description,
                "acceptance_criteria": criteria,
                "target_task_id": None,
                "suggested_parent_task_id": suggested_parent_id,
                "suggested_module_id": suggested_module_id,
                "suggested_assignee_ids": assignees[:5],
                "suggested_weight": weight,
                "source_commit_ids": commit_ids[:40],
                "rationale": rationale,
                "confidence": 0.78 if len(items) >= 2 else 0.72,
            }
        )
    return {"suggestions": suggestions}
