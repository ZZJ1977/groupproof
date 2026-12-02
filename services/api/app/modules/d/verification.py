"""D1-03/04: conservative, traceable per-criterion acceptance suggestions."""

from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID

from sqlalchemy import inspect as sa_inspect
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.db.models import User
from app.modules.a.ai import AIUsageContext, EvidenceMatchInput, match_evidence, normalize_locale
from app.modules.a.ai.schemas import CriterionBrief, EvidenceBrief
from app.modules.b.models import BTaskMeta
from app.modules.c.files_models import LogicalFile
from app.modules.c.models import Evidence, EvidenceSourceSnapshot
from app.modules.c.permissions import get_project_access, require_execution_write, require_task_plan
from app.modules.d.integrity import AcceptanceTransitionProvider, require_task, run_check
from app.modules.d.models import CriterionResult, IntegrityCheck, VerificationRun


def deterministic_result(
    session: Session, evidence: Evidence, *, locale: str | None = None
) -> tuple[str, str]:
    loc = normalize_locale(locale)
    is_en = loc == "en"
    is_hant = loc == "zh-Hant"

    def _msg(zh_hans: str, zh_hant: str, en: str) -> str:
        return en if is_en else zh_hant if is_hant else zh_hans

    snapshot = session.scalar(
        select(EvidenceSourceSnapshot)
        .where(EvidenceSourceSnapshot.evidence_id == evidence.id)
        .order_by(EvidenceSourceSnapshot.version_no.desc())
        .limit(1)
    )
    if not snapshot or snapshot.content_json.get("availability") != "available":
        return "failed", _msg("来源不可用。", "來源不可用。", "Source is unavailable.")
    source = snapshot.content_json.get("source") or {}
    if evidence.source_type in {"file", "screenshot"}:
        try:
            file_id = UUID(source["file_id"])
        except (KeyError, TypeError, ValueError):
            return "uncertain", _msg(
                "文件正式版本无法核对。",
                "檔案正式版本無法核對。",
                "Official file version could not be verified.",
            )
        file = session.get(LogicalFile, file_id)
        if (
            file
            and file.project_id == evidence.project_id
            and file.official_version_no == source.get("version_no")
        ):
            return "passed", _msg(
                "文件版本已设为正式版。",
                "檔案版本已設為正式版。",
                "File version is marked as official.",
            )
        return "failed", _msg(
            "文件版本尚未设为正式版。",
            "檔案版本尚未設為正式版。",
            "File version is not marked as official.",
        )
    if evidence.source_type == "github":
        if source.get("kind") == "pull_request":
            return (
                ("passed", _msg("PR 已合并。", "PR 已合併。", "PR is merged."))
                if source.get("state") == "merged"
                else ("failed", _msg("PR 尚未合并。", "PR 尚未合併。", "PR is not merged yet."))
            )
        if source.get("kind") == "ci_run":
            return (
                ("passed", _msg("CI 已通过。", "CI 已通過。", "CI passed."))
                if source.get("state") == "success"
                else ("failed", _msg("CI 尚未通过。", "CI 尚未通過。", "CI has not passed."))
            )
    return "uncertain", _msg(
        "此证据类型没有确定性验收规则，需人工核对。",
        "此證據類型沒有確定性驗收規則，需人工核對。",
        "No deterministic rule for this evidence type; manual review required.",
    )


def _task_origin_context(session: Session, task_id: UUID, *, locale: str | None = None) -> dict:
    loc = normalize_locale(locale)
    origin = "manual"
    discovered_from = None
    bind = session.get_bind()
    if bind is not None and sa_inspect(bind).has_table(BTaskMeta.__tablename__):
        meta = session.get(BTaskMeta, task_id)
        if meta is not None:
            origin = str(meta.origin or "manual")
            discovered_from = meta.discovered_from_json
    is_code = origin == "ai_code"
    note: str | None = None
    if is_code:
        if loc == "en":
            note = (
                'This is a "Code-Discovered" supplemental task whose candidate criteria were '
                "inferred from existing code; please manually verify business value, edge cases, "
                "and real test/runtime evidence."
            )
        elif loc == "zh-Hant":
            note = (
                "該任務屬於「程式碼演進增補任務」，其候選交付標準由已有程式碼反推生成，"
                "請重點人工複核業務價值、邊界條件及真實測試/執行證據。"
            )
        else:
            note = (
                "该任务属于「代码演进增补任务」，其候选交付标准由已有代码反推生成，"
                "请重点人工复核业务价值、边界条件及真实测试/运行证据。"
            )
    return {
        "origin": origin,
        "is_code_discovered": is_code,
        "discovered_from": discovered_from,
        "code_discovered_review_note": note,
    }


def verification_data(session: Session, run: VerificationRun, *, locale: str | None = None) -> dict:
    check = session.get(IntegrityCheck, run.integrity_check_id)
    details = {row["criterion_id"]: row for row in (check.details_json or [])} if check else {}
    rows = session.scalars(
        select(CriterionResult)
        .where(CriterionResult.verification_run_id == run.id)
        .order_by(CriterionResult.created_at, CriterionResult.id)
    ).all()
    return {
        "id": str(run.id),
        "project_id": str(run.project_id),
        "task_id": str(run.task_id),
        "integrity_check_id": str(run.integrity_check_id),
        "result": run.result,
        "status": run.status,
        "engine_version": run.engine_version,
        "created_at": run.created_at.isoformat() if run.created_at else None,
        **_task_origin_context(session, run.task_id, locale=locale),
        "criteria": [
            {
                "criterion_id": str(row.criterion_id),
                "text": details.get(str(row.criterion_id), {}).get("text", ""),
                "evidence": details.get(str(row.criterion_id), {}).get("evidence", []),
                "result": row.result,
                "reason": row.reason,
                "remediation": row.remediation,
            }
            for row in rows
        ],
    }


def latest_verification(
    session: Session,
    project_id: UUID,
    task_id: UUID,
    user: User,
    *,
    locale: str | None = None,
) -> dict | None:
    get_project_access(session, user, project_id)
    require_task(session, project_id, task_id)
    run = session.scalar(
        select(VerificationRun)
        .where(VerificationRun.project_id == project_id, VerificationRun.task_id == task_id)
        .order_by(VerificationRun.created_at.desc(), VerificationRun.id.desc())
    )
    return verification_data(session, run, locale=locale) if run else None


def run_verification(
    session: Session,
    project_id: UUID,
    task_id: UUID,
    user: User,
    *,
    locale: str | None = None,
) -> dict:
    loc = normalize_locale(locale)
    is_en = loc == "en"
    is_hant = loc == "zh-Hant"
    access = get_project_access(session, user, project_id, lock=True)
    task = require_task(session, project_id, task_id)
    has_frozen_plan = getattr(access, "has_frozen_plan", False)
    user_confirmed = getattr(access, "user_confirmed_planning", False)
    require_execution_write(
        access.project,
        access.course,
        latest_plan=access.latest_plan,
        has_frozen_plan=has_frozen_plan,
        user_confirmed=user_confirmed,
    )
    require_task_plan(access.latest_plan, task_id, allow_confirmed_pending=user_confirmed)
    if not access.member:
        raise ApiError(403, "VERIFICATION_DENIED", "No permission to verify this task.")
    if task.status != "pending_verification":
        raise ApiError(409, "INVALID_TASK_STATE", "Task must be pending verification.")
    # Evidence may have been withdrawn since the page's last check.
    check = run_check(session, project_id, task_id, user)
    if check["status"] != "passed":
        raise ApiError(409, "INCOMPLETE_EVIDENCE", "Run the completeness check first.")
    get_project_access(session, user, project_id, lock=True)
    AcceptanceTransitionProvider(session, UUID(check["id"])).authorize(
        SimpleNamespace(task=task, project=access.project), user, "pending_verification", "recheck"
    )
    from app.modules.d.acceptance import invalidate_for_task

    invalidate_reason = (
        "A new verification run superseded the previous acceptance result."
        if is_en
        else "已執行新的驗收，舊驗收結果失效"
        if is_hant
        else "已运行新的验收，旧验收结果失效"
    )
    invalidate_for_task(session, task_id, user.id, invalidate_reason)
    checked = session.get(IntegrityCheck, UUID(check["id"]))
    now = datetime.now(UTC)
    run = VerificationRun(
        integrity_check_id=checked.id,
        project_id=project_id,
        task_id=task_id,
        triggered_by=user.id,
        task_version=task.lock_version,
        result="uncertain",
        status="completed",
        engine_version="deterministic-v1+ai-advice",
        started_at=now,
        completed_at=now,
    )
    session.add(run)
    session.flush()
    outcomes: list[str] = []
    join_sep = "; " if is_en else "；"
    remediation_text = (
        "Assignee must manually confirm each criterion; this result is not formal acceptance."
        if is_en
        else "請負責人逐項人工確認；本結果不是正式驗收。"
        if is_hant
        else "请负责人逐项人工确认；本结果不是正式验收。"
    )
    for detail in checked.details_json or []:
        evidence_ids = [UUID(row["id"]) for row in detail["evidence"]]
        evidence = session.scalars(select(Evidence).where(Evidence.id.in_(evidence_ids))).all()
        rules = [deterministic_result(session, item, locale=loc) for item in evidence]
        result = (
            "passed"
            if any(state == "passed" for state, _ in rules)
            else (
                "failed" if rules and all(state == "failed" for state, _ in rules) else "uncertain"
            )
        )
        outcomes.append(result)
        deterministic = join_sep.join(reason for _, reason in rules)
        suggestion = (
            "AI is temporarily unavailable; please review manually."
            if is_en
            else "AI 暫時不可用；請人工複核。"
            if is_hant
            else "AI 暂不可用；请人工复核。"
        )
        try:
            advice = match_evidence(
                EvidenceMatchInput(
                    project_id=project_id,
                    locale=loc,
                    criterion=CriterionBrief(id=UUID(detail["criterion_id"]), text=detail["text"]),
                    evidence=[
                        EvidenceBrief(
                            id=item.id,
                            kind=item.source_type,
                            text=f"{item.title}: {item.description}"[:8000],
                        )
                        for item in evidence
                    ],
                ),
                usage=AIUsageContext(user_id=user.id, project_id=project_id),
            )
            if advice.is_placeholder:
                suggestion = (
                    "AI returned a demo placeholder result; please review manually."
                    if is_en
                    else "AI 僅返回展示佔位結果；請人工複核。"
                    if is_hant
                    else "AI 仅返回演示占位结果；请人工复核。"
                )
            elif is_en:
                suggestion = f"AI Suggestion: {advice.verdict}; {'; '.join(advice.reasons)}"
            elif is_hant:
                suggestion = f"AI 建議：{advice.verdict}；{'；'.join(advice.reasons)}"
            else:
                suggestion = f"AI 建议：{advice.verdict}；{'；'.join(advice.reasons)}"
        except ApiError as exc:
            if exc.code != "AI_UNAVAILABLE":
                raise
        session.add(
            CriterionResult(
                verification_run_id=run.id,
                criterion_id=UUID(detail["criterion_id"]),
                result=result,
                reason=f"{deterministic} {suggestion}",
                remediation=remediation_text,
            )
        )
    run.result = (
        "passed"
        if outcomes and all(item == "passed" for item in outcomes)
        else ("failed" if "failed" in outcomes else "uncertain")
    )
    session.commit()
    session.refresh(run)
    return verification_data(session, run, locale=loc)
