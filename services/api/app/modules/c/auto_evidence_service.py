"""C 证据中心三源自动归集服务（GitHub 提交 + 项目文件 + 飞书 AI 协作结论）。

原则：
- 幂等：重复执行不会为同一 (task, source_identity) 重复生成有效候选证据；
- 保守且可审计：仅生成 ``status="candidate"`` 候选证据，仍由人工核对确认后转为正式证据；
- 快照一致：GitHub / 文件 / 飞书三种来源均复用各自规范适配器构造 ``VerifiedSource``，
  保证后续「来源复核」与「证据完整性检查」完全兼容。
"""

from __future__ import annotations

import logging
import re
from collections import defaultdict
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import AcceptanceCriterion, FunctionalModule, Task, TaskAssignee, User
from app.modules.a import ai, feishu, feishu_insights
from app.modules.a.models import FeishuAttachment, FeishuMessage
from app.modules.c import file_evidence
from app.modules.c.evidence_service import require_contributor
from app.modules.c.files_models import FileVersion, LogicalFile
from app.modules.c.github_evidence import reconcile_github_evidence
from app.modules.c.integration_events import content_hash
from app.modules.c.models import (
    Evidence,
    EvidenceCriterion,
    EvidenceDecision,
    EvidenceSourceSnapshot,
)
from app.modules.c.permissions import get_project_access

logger = logging.getLogger("groupproof.c.auto_evidence")

_TASK_CODE_RE = re.compile(r"(?<![A-Za-z0-9])(T-\d{1,4})(?![A-Za-z0-9])", re.IGNORECASE)
_PREFIX_CODE_RE = re.compile(r"(?<![A-Za-z0-9])([A-E]\d{1,2})(?![A-Za-z0-9])", re.IGNORECASE)
_ASCII_TOKEN_RE = re.compile(r"[a-z][a-z0-9_-]{2,}", re.IGNORECASE)
_CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]{2,}")
_STOPWORDS = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "from",
        "this",
        "that",
        "pdf",
        "docx",
        "doc",
        "png",
        "jpg",
        "jpeg",
        "md",
        "txt",
        "csv",
        "zip",
        "json",
        "file",
        "files",
        "project",
        "groupproof",
        "docs",
        "document",
        "report",
        "readme",
        "项目",
        "文档",
        "文件",
        "资料",
        "功能",
        "模块",
        "任务",
        "设计",
        "实现",
        "系统",
        "管理",
        "支持",
        "完成",
    }
)
_SCREENSHOT_HINTS = (
    "screenshot",
    "screen",
    "ui",
    "preview",
    "截图",
    "界面",
    "页面",
    "原型",
    "效果",
)
_FEISHU_CATEGORY_LABELS = {
    "division_confirm": "分工与方案确认",
    "task_progress": "任务推进",
    "doc_review": "文档与规范",
    "decision": "团队决策",
    "blocker": "待跟进风险",
}
_FEISHU_CATEGORY_LABELS_EN = {
    "division_confirm": "Division & Plan",
    "task_progress": "Task Progress",
    "doc_review": "Docs & Specs",
    "decision": "Team Decision",
    "blocker": "Follow-up Risk",
}
_FEISHU_CATEGORY_LABELS_HANT = {
    "division_confirm": "分工與方案確認",
    "task_progress": "任務推進",
    "doc_review": "文件與規範",
    "decision": "團隊決策",
    "blocker": "待跟進風險",
}


def _feishu_category_label(category: str, locale: str) -> str:
    if locale == "en":
        return _FEISHU_CATEGORY_LABELS_EN.get(category, "Collaboration Insight")
    if locale == "zh-Hant":
        return _FEISHU_CATEGORY_LABELS_HANT.get(category, "協作結論")
    return _FEISHU_CATEGORY_LABELS.get(category, "协作结论")


def _extract_tokens(text: str) -> set[str]:
    tokens: set[str] = set()
    for word in _ASCII_TOKEN_RE.findall(text or ""):
        low = word.lower().strip("_-")
        if len(low) >= 3 and low not in _STOPWORDS:
            tokens.add(low)
    for run in _CJK_RUN_RE.findall(text or ""):
        if len(run) <= 4 and run not in _STOPWORDS:
            tokens.add(run)
        for idx in range(len(run) - 1):
            gram = run[idx : idx + 2]
            if gram not in _STOPWORDS:
                tokens.add(gram)
    return tokens


def _pick_author(preferred: UUID | None, task_assignees: set[UUID], fallback: UUID) -> UUID:
    if preferred is not None and (not task_assignees or preferred in task_assignees):
        return preferred
    if task_assignees:
        return sorted(task_assignees, key=str)[0]
    return preferred or fallback


def _match_criteria(text_tokens: set[str], criteria: list[AcceptanceCriterion]) -> list[UUID]:
    if not criteria:
        return []
    scored: list[tuple[int, UUID]] = []
    for crit in criteria:
        overlap = len(text_tokens & _extract_tokens(crit.text or ""))
        if overlap > 0:
            scored.append((overlap, crit.id))
    if scored:
        scored.sort(key=lambda item: (-item[0], str(item[1])))
        return [cid for _, cid in scored[:2]]
    return [criteria[0].id]


def _load_active_identities(session: Session, project_id: UUID) -> set[tuple[UUID, str, str]]:
    """返回项目内未失效的 (task_id, source_type, source_identity) 集合，用于严格幂等去重。"""
    rows = session.execute(
        select(Evidence.task_id, Evidence.source_type, EvidenceSourceSnapshot.source_identity)
        .join(EvidenceSourceSnapshot, EvidenceSourceSnapshot.evidence_id == Evidence.id)
        .where(
            Evidence.project_id == project_id,
            Evidence.status.in_(("candidate", "pending_confirmation", "formal")),
            Evidence.source_changed.is_(False),
            EvidenceSourceSnapshot.version_no == 1,
        )
    ).all()
    return {(task_id, stype, identity) for task_id, stype, identity in rows}


def _collect_project_files(
    session: Session,
    project_id: UUID,
    actor_id: UUID,
    tasks: list[Task],
    task_codes: dict[UUID, str],
    modules_by_id: dict[UUID, str],
    assignees_by_task: dict[UUID, set[UUID]],
    criteria_by_task: dict[UUID, list[AcceptanceCriterion]],
    active_keys: set[tuple[UUID, str, str]],
    *,
    locale: str = "zh-Hans",
) -> int:
    if not tasks:
        return 0

    logical_files = list(
        session.scalars(
            select(LogicalFile)
            .where(LogicalFile.project_id == project_id)
            .order_by(LogicalFile.updated_at.desc(), LogicalFile.id.asc())
        ).all()
    )
    if not logical_files:
        return 0

    file_ids = [lf.id for lf in logical_files]
    versions_by_file: dict[UUID, dict[int, FileVersion]] = defaultdict(dict)
    for ver in session.scalars(select(FileVersion).where(FileVersion.file_id.in_(file_ids))).all():
        versions_by_file[ver.file_id][ver.version_no] = ver

    task_by_code = {
        code.upper(): task
        for task_id, code in task_codes.items()
        for task in tasks
        if task.id == task_id
    }
    task_by_prefix: dict[str, Task] = {}
    task_tokens: dict[UUID, set[str]] = {}
    for task in tasks:
        prefix_match = _PREFIX_CODE_RE.search(task.title or "")
        if prefix_match:
            task_by_prefix.setdefault(prefix_match.group(1).upper(), task)
        mod_name = modules_by_id.get(task.module_id, "") if task.module_id else ""
        crit_text = " ".join(c.text for c in criteria_by_task.get(task.id, []))
        task_tokens[task.id] = _extract_tokens(
            f"{task.title} {task.description or ''} {mod_name} {crit_text}"
        )

    created = 0
    for lf in logical_files:
        ver_map = versions_by_file.get(lf.id) or {}
        preferred_no = lf.official_version_no or lf.latest_version_no
        version = ver_map.get(preferred_no) or ver_map.get(lf.latest_version_no)
        if version is None:
            continue

        file_text = f"{lf.name} {version.original_name}"
        file_tokens = _extract_tokens(file_text)
        matched_task: Task | None = None

        code_match = _TASK_CODE_RE.search(file_text)
        if code_match:
            matched_task = task_by_code.get(code_match.group(1).upper())
        if matched_task is None:
            prefix_match = _PREFIX_CODE_RE.search(file_text)
            if prefix_match:
                matched_task = task_by_prefix.get(prefix_match.group(1).upper())
        if matched_task is None and file_tokens:
            best_score = 0
            for task in tasks:
                overlap = len(file_tokens & task_tokens.get(task.id, set()))
                if overlap > best_score:
                    best_score = overlap
                    matched_task = task
            # 正式文件至少命中 1 个有效关键词即可归集；草稿文件要求至少命中 2 个关键词避免噪声
            min_score = 1 if lf.official_version_no is not None else 2
            if best_score < min_score:
                matched_task = None

        if matched_task is None:
            continue

        lower_name = file_text.lower()
        is_image = version.mime_type in {"image/png", "image/jpeg"}
        kind = (
            "screenshot"
            if (is_image and any(h in lower_name for h in _SCREENSHOT_HINTS))
            else "file"
        )
        dedup_key = (matched_task.id, kind, str(lf.id))
        alt_key = (matched_task.id, "screenshot" if kind == "file" else "file", str(lf.id))
        if dedup_key in active_keys or alt_key in active_keys:
            continue

        source = file_evidence._snapshot(lf, version, kind)
        cids = _match_criteria(file_tokens, criteria_by_task.get(matched_task.id, []))
        author_id = _pick_author(
            version.uploaded_by, assignees_by_task.get(matched_task.id, set()), actor_id
        )
        if locale == "en":
            ver_status = (
                "Official version"
                if lf.official_version_no == version.version_no
                else "Latest version"
            )
            ev_title = f"[Project File] {lf.name} (v{version.version_no})"[:240]
            ev_desc = (
                f"Auto-collected from project files ({ver_status} · {version.original_name}).\n"
                f"Task: {task_codes.get(matched_task.id, '')} {matched_task.title}"
            ).strip()[:30000]
            file_reason = "Auto-collected project file as candidate evidence."
        elif locale == "zh-Hant":
            ver_status = "正式版本" if lf.official_version_no == version.version_no else "最新版本"
            ev_title = f"[專案資料] {lf.name} (v{version.version_no})"[:240]
            ev_desc = (
                f"自動歸集自專案資料庫（{ver_status} · {version.original_name}）。\n"
                f"所屬任務：{task_codes.get(matched_task.id, '')} {matched_task.title}"
            ).strip()[:30000]
            file_reason = "系統自動歸集專案檔案為候選證據。"
        else:
            ver_status = "正式版本" if lf.official_version_no == version.version_no else "最新版本"
            ev_title = f"[项目资料] {lf.name} (v{version.version_no})"[:240]
            ev_desc = (
                f"自动归集自项目资料库（{ver_status} · {version.original_name}）。\n"
                f"所属任务：{task_codes.get(matched_task.id, '')} {matched_task.title}"
            ).strip()[:30000]
            file_reason = "系统自动归集项目文件为候选证据。"

        ev_id = uuid4()
        session.add(
            Evidence(
                id=ev_id,
                project_id=project_id,
                task_id=matched_task.id,
                author_id=author_id,
                title=ev_title,
                description=ev_desc,
                source_type=kind,
                source_url=None,
                source_reference_id=None,
                status="candidate",
                lock_version=0,
                source_changed=False,
            )
        )
        session.flush()
        for cid in cids:
            session.add(EvidenceCriterion(evidence_id=ev_id, criterion_id=cid))
        session.add(
            EvidenceSourceSnapshot(
                evidence_id=ev_id,
                version_no=1,
                source_identity=source.identity,
                source_revision=source.revision,
                content_hash=content_hash(
                    {"availability": source.availability, "source": source.content}
                ),
                content_json={
                    "source_id": str(version.id),
                    "availability": source.availability,
                    "source": source.content,
                },
                captured_by=actor_id,
            )
        )
        session.add(
            EvidenceDecision(
                evidence_id=ev_id,
                actor_id=actor_id,
                decision="submitted",
                resulting_status="candidate",
                reason=file_reason,
            )
        )
        active_keys.add(dedup_key)
        created += 1

    return created


def _collect_feishu_insights(
    session: Session,
    user: User,
    project_id: UUID,
    tasks: list[Task],
    task_codes: dict[UUID, str],
    assignees_by_task: dict[UUID, set[UUID]],
    criteria_by_task: dict[UUID, list[AcceptanceCriterion]],
    active_keys: set[tuple[UUID, str, str]],
    *,
    locale: str = "zh-Hans",
) -> int:
    if not tasks:
        return 0

    tasks_by_id = {task.id: task for task in tasks}
    tasks_by_code = {
        code.upper(): task
        for task_id, code in task_codes.items()
        if (task := tasks_by_id.get(task_id))
    }
    member_map = feishu._load_feishu_member_map(session, project_id)

    all_msgs = {
        row.id: row
        for row in session.scalars(
            select(FeishuMessage).where(
                FeishuMessage.project_id == project_id, FeishuMessage.deleted.is_(False)
            )
        ).all()
    }
    if not all_msgs:
        return 0

    attachments_by_msg: dict[UUID, list[FeishuAttachment]] = defaultdict(list)
    for att in session.scalars(
        select(FeishuAttachment).where(FeishuAttachment.message_row_id.in_(list(all_msgs.keys())))
    ).all():
        attachments_by_msg[att.message_row_id].append(att)

    candidates: list[tuple[Task, FeishuMessage, str, str, set[str]]] = []

    try:
        insights_data = feishu_insights.get_collaboration_insights(
            session, user, project_id, locale=locale
        )
    except Exception:  # noqa: BLE001 - 飞书洞察不可用时不阻断其它来源归集
        insights_data = {"items": []}

    for item in insights_data.get("items") or []:
        linked = item.get("linked_tasks") or []
        item_msgs = item.get("messages") or []
        if not linked or not item_msgs:
            continue
        anchor_msg: FeishuMessage | None = None
        for m in item_msgs:
            raw_id = m.get("id")
            try:
                msg_uuid = raw_id if isinstance(raw_id, UUID) else UUID(str(raw_id))
            except (TypeError, ValueError):
                continue
            row = all_msgs.get(msg_uuid)
            if row is not None and not row.deleted and (row.text or "").strip():
                anchor_msg = row
                break
        if anchor_msg is None:
            continue

        cat_label = _feishu_category_label(str(item.get("category") or ""), locale)
        title_core = (
            str(item.get("title") or "").strip() or anchor_msg.text.strip().splitlines()[0][:60]
        )
        summary = str(item.get("summary") or "").strip()
        basis = str(item.get("judgment_basis") or "").strip()
        if locale == "en":
            ev_title = f"[Feishu · {cat_label}] {title_core}"[:240]
            basis_line = f"Reasoning: {basis}" if basis else ""
        elif locale == "zh-Hant":
            ev_title = f"[飛書·{cat_label}] {title_core}"[:240]
            basis_line = f"判斷依據：{basis}" if basis else ""
        else:
            ev_title = f"[飞书·{cat_label}] {title_core}"[:240]
            basis_line = f"判断依据：{basis}" if basis else ""
        desc_parts = [p for p in [summary, basis_line] if p]
        ev_desc = ("\n".join(desc_parts) or anchor_msg.text.strip())[:30000]
        toks = _extract_tokens(f"{title_core} {summary} {anchor_msg.text}")

        for lt in linked:
            raw_tid = lt.get("id")
            try:
                tid = raw_tid if isinstance(raw_tid, UUID) else UUID(str(raw_tid))
            except (TypeError, ValueError):
                continue
            task = tasks_by_id.get(tid)
            if task is not None:
                candidates.append((task, anchor_msg, ev_title, ev_desc, toks))

    # 兜底：若尚未生成 AI 协作结论，按消息中显式提及的任务编号（如 #T-001）自动归集
    if not candidates:
        fallback_prefix = (
            "[Feishu Collaboration]"
            if locale == "en"
            else "[飛書協作]"
            if locale == "zh-Hant"
            else "[飞书协作]"
        )
        for msg in sorted(
            all_msgs.values(), key=lambda m: (m.occurred_at, str(m.id)), reverse=True
        ):
            text = (msg.text or "").strip()
            if not text:
                continue
            for match in _TASK_CODE_RE.finditer(text):
                task = tasks_by_code.get(match.group(1).upper())
                if task is None:
                    continue
                first_line = text.splitlines()[0][:80]
                candidates.append(
                    (
                        task,
                        msg,
                        f"{fallback_prefix} {first_line}"[:240],
                        text[:30000],
                        _extract_tokens(text),
                    )
                )

    created = 0
    for task, msg, ev_title, ev_desc, toks in candidates:
        dedup_key = (task.id, "feishu", msg.message_id)
        if dedup_key in active_keys:
            continue
        atts = attachments_by_msg.get(msg.id, [])
        record = feishu._record(msg, atts, full=True, member_map=member_map)
        source = record.source
        if source.availability != "available" or not source.snapshot_complete:
            continue

        cids = _match_criteria(toks, criteria_by_task.get(task.id, []))
        author_id = _pick_author(record.author_id, assignees_by_task.get(task.id, set()), user.id)
        ev_id = uuid4()
        session.add(
            Evidence(
                id=ev_id,
                project_id=project_id,
                task_id=task.id,
                author_id=author_id,
                title=ev_title,
                description=ev_desc,
                source_type="feishu",
                source_url=None,
                source_reference_id=None,
                status="candidate",
                lock_version=0,
                source_changed=False,
            )
        )
        session.flush()
        for cid in cids:
            session.add(EvidenceCriterion(evidence_id=ev_id, criterion_id=cid))
        session.add(
            EvidenceSourceSnapshot(
                evidence_id=ev_id,
                version_no=1,
                source_identity=source.identity,
                source_revision=source.revision,
                content_hash=content_hash(
                    {"availability": source.availability, "source": source.content}
                ),
                content_json={
                    "source_id": str(msg.id),
                    "availability": source.availability,
                    "source": source.content,
                },
                captured_by=user.id,
            )
        )
        feishu_reason = (
            "Auto-collected Feishu collaboration record as candidate evidence."
            if locale == "en"
            else "系統自動歸集飛書協作記錄為候選證據。"
            if locale == "zh-Hant"
            else "系统自动归集飞书协作记录为候选证据。"
        )
        session.add(
            EvidenceDecision(
                evidence_id=ev_id,
                actor_id=user.id,
                decision="submitted",
                resulting_status="candidate",
                reason=feishu_reason,
            )
        )
        active_keys.add(dedup_key)
        created += 1

    return created


def auto_collect_project_evidence(
    session: Session,
    user: User,
    project_id: UUID,
    *,
    locale: str | None = None,
) -> dict[str, int]:
    """一键三源自动归集：同步并自愈 GitHub 证据 + 归集项目资料 + 归集飞书 AI 协作结论。"""
    loc = ai.normalize_locale(locale)
    access = get_project_access(session, user, project_id, lock=True)
    require_contributor(access)

    # 1. 先运行 GitHub 证据对账（自愈因分支变动误标的 candidate 来源已变化）
    before_changed = {
        ev_id
        for ev_id in session.scalars(
            select(Evidence.id).where(
                Evidence.project_id == project_id,
                Evidence.source_type == "github",
                Evidence.status == "candidate",
                Evidence.source_changed.is_(True),
            )
        ).all()
    }
    try:
        reconcile_github_evidence(session, user, project_id)
    except Exception as exc:  # noqa: BLE001 - 不因单一外部适配器失败阻断文件/飞书归集
        logger.warning("auto_collect reconcile_github_evidence skipped: %s", exc)
    after_changed = {
        ev_id
        for ev_id in session.scalars(
            select(Evidence.id).where(
                Evidence.project_id == project_id,
                Evidence.source_type == "github",
                Evidence.status == "candidate",
                Evidence.source_changed.is_(True),
            )
        ).all()
    }
    github_healed = len(before_changed - after_changed)

    # 2. 归集 GitHub 代码候选证据
    github_created = 0
    try:
        from app.modules.b import code_progress_service

        res = code_progress_service.sync_task_code_progress(
            session, project_id, actor=user, require_member_auth=False, locale=loc
        )
        github_created = int(res.evidences_created or 0)
    except Exception as exc:  # noqa: BLE001 - 代码进度同步异常时不阻断文件与飞书归集
        logger.warning("auto_collect sync_task_code_progress skipped: %s", exc)

    # 3. 加载项目任务、模块、负责人与验收标准，供文件与飞书匹配
    tasks = list(
        session.scalars(
            select(Task)
            .where(Task.project_id == project_id)
            .order_by(Task.created_at.asc(), Task.id.asc())
        ).all()
    )
    task_codes = {task.id: f"T-{idx:03d}" for idx, task in enumerate(tasks, start=1)}
    modules_by_id = {
        mod.id: mod.name
        for mod in session.scalars(
            select(FunctionalModule).where(FunctionalModule.project_id == project_id)
        ).all()
    }
    task_ids = [task.id for task in tasks]
    assignees_by_task: dict[UUID, set[UUID]] = defaultdict(set)
    criteria_by_task: dict[UUID, list[AcceptanceCriterion]] = defaultdict(list)
    if task_ids:
        for ta in session.scalars(
            select(TaskAssignee).where(TaskAssignee.task_id.in_(task_ids))
        ).all():
            assignees_by_task[ta.task_id].add(ta.user_id)
        for crit in session.scalars(
            select(AcceptanceCriterion)
            .where(AcceptanceCriterion.task_id.in_(task_ids))
            .order_by(AcceptanceCriterion.sort_order.asc(), AcceptanceCriterion.id.asc())
        ).all():
            criteria_by_task[crit.task_id].append(crit)

    active_keys = _load_active_identities(session, project_id)

    file_created = _collect_project_files(
        session,
        project_id,
        user.id,
        tasks,
        task_codes,
        modules_by_id,
        assignees_by_task,
        criteria_by_task,
        active_keys,
        locale=loc,
    )
    feishu_created = _collect_feishu_insights(
        session,
        user,
        project_id,
        tasks,
        task_codes,
        assignees_by_task,
        criteria_by_task,
        active_keys,
        locale=loc,
    )
    session.flush()
    return {
        "github_created": github_created,
        "github_healed": github_healed,
        "file_created": file_created,
        "feishu_created": feishu_created,
        "total_created": github_created + file_created + feishu_created,
    }
