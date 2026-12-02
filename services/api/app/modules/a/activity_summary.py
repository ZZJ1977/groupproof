"""Evidence-grounded, cacheable summaries for source activities.

The source row remains canonical.  A summary is an optional projection: a failed
or stale model call never removes or changes the original GitHub activity.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.db.models import User
from app.modules.a import ai, github, github_activity, permissions
from app.modules.a.ai.provider import AIUnavailable, get_provider
from app.modules.a.ai.usage import AIUsageContext
from app.modules.a.models import ActivitySummary, GithubActivity, GithubRepoLink

logger = logging.getLogger("groupproof.a.activity_summary")

PROMPT_VERSION = "activity-summary-v2"
SUMMARY_STATUSES = ("not_generated", "pending", "ready", "failed", "unsupported")
MAX_AUTO_SUMMARY_PER_SYNC = 20
_FAILED_RETRY_COOLDOWN_MINUTES = 10


def source_type_for_locale(locale: str | None) -> str:
    """Isolate cached GitHub commit summaries per locale without DB migrations."""
    loc = ai.normalize_locale(locale)
    return "github" if loc == "zh-Hans" else f"github:{loc}"


def _unsupported_context(locale: str | None) -> list[str]:
    loc = ai.normalize_locale(locale)
    if loc == "en":
        return ["AI summary is currently supported only for available GitHub commits."]
    if loc == "zh-Hant":
        return ["首期僅對仍可讀取的 GitHub commit 生成摘要"]
    return ["首期只对仍可读取的 GitHub commit 生成摘要"]


def _hydrate_commit_detail(session: Session, row: GithubActivity) -> None:
    """若该提交入库时未拉取文件差异，在 AI 分析前按需补拉一次（只读、失败不阻断）。"""
    if row.kind != "commit" or row.deleted:
        return
    if isinstance(row.detail, dict) and row.detail.get("files_fetched") is True:
        return
    settings = github.github_settings()
    if settings is None:
        return
    link = session.get(GithubRepoLink, row.link_id)
    if link is None:
        return
    client = github.GithubClient(settings)
    try:
        commit_detail = client.commit_detail(
            link.owner, link.repo, row.external_id, link.installation_id
        )
        if not isinstance(commit_detail, dict):
            return
        files, files_truncated, stats = github_activity._commit_detail(commit_detail)
        merged = dict(row.detail) if isinstance(row.detail, dict) else {"sha": row.external_id}
        merged.update({"files_fetched": True, "files": files, "files_truncated": files_truncated})
        merged.update(stats)
        row.detail = merged
        session.flush()
    except Exception:  # noqa: BLE001 - 按需补拉失败时退回现有提交信息，绝不阻断摘要生成
        return
    finally:
        client.close()


def _metadata(row: GithubActivity) -> dict[str, str | int | float | bool | None]:
    source = row.detail if isinstance(row.detail, dict) else {}
    return {
        str(key): value
        for key, value in source.items()
        if key != "_github_actor_account_id"
        and isinstance(value, str | int | float | bool | type(None))
    }


def _files(row: GithubActivity) -> list[ai.ActivityFileChange]:
    source = row.detail if isinstance(row.detail, dict) else {}
    raw_files = source.get("files")
    if not isinstance(raw_files, list):
        return []
    files: list[ai.ActivityFileChange] = []
    for item in raw_files:
        if not isinstance(item, dict):
            continue
        try:
            files.append(ai.ActivityFileChange.model_validate(item))
        except Exception:  # noqa: BLE001 - malformed provider detail is not a reason to block the source
            continue
    return files


def build_input(row: GithubActivity, *, locale: str | None = None) -> ai.ActivitySummaryInput:
    """Map a source row to the generic prompt contract, without project-specific prose."""
    loc = ai.normalize_locale(locale)
    unknown_author = "Unknown author" if loc == "en" else "未知作者"
    return ai.ActivitySummaryInput(
        project_id=row.project_id,
        locale=loc,
        platform="github",
        record_kind=row.kind,
        source_revision=row.revision,
        actor_name=row.author_name or row.author_login or unknown_author,
        actor_login=row.author_login,
        occurred_at=(
            row.occurred_at if row.occurred_at.tzinfo else row.occurred_at.replace(tzinfo=UTC)
        ).isoformat(),
        title=row.title,
        body="" if row.deleted else row.summary,
        metadata=_metadata(row),
        files=_files(row),
        diff_truncated=bool((row.detail or {}).get("files_truncated"))
        if isinstance(row.detail, dict)
        else False,
    )


def input_hash(payload: ai.ActivitySummaryInput) -> str:
    dumped = payload.model_dump(mode="json")
    # Preserve exact input_hash for legacy zh-Hans cached summaries in production DB.
    if dumped.get("locale") == "zh-Hans":
        dumped.pop("locale", None)
    encoded = json.dumps(dumped, ensure_ascii=False, sort_keys=True).encode()
    return hashlib.sha256(encoded).hexdigest()


def _base(source_id: UUID, payload: ai.ActivitySummaryInput, *, status: str) -> dict[str, Any]:
    return {
        "source_id": str(source_id),
        "status": status,
        "source_revision": payload.source_revision,
        "prompt_version": PROMPT_VERSION,
        "input_hash": input_hash(payload),
        "headline": None,
        "implementation": None,
        "impact": None,
        "verification": [],
        "risks": [],
        "evidence": [],
        "confidence": None,
        "insufficient_context": [],
        "provider": None,
        "model": None,
        "is_placeholder": False,
        "needs_human_review": True,
        "error_code": None,
        "generated_at": None,
    }


def _apply_row(data: dict[str, Any], row: ActivitySummary | None) -> dict[str, Any]:
    if row is None:
        return data
    data["status"] = row.status
    data["provider"] = row.provider
    data["model"] = row.model
    data["is_placeholder"] = row.is_placeholder
    data["needs_human_review"] = row.needs_human_review
    data["error_code"] = row.error_code
    data["generated_at"] = row.generated_at.isoformat() if row.generated_at else None
    if isinstance(row.result_json, dict):
        for key in (
            "headline",
            "implementation",
            "impact",
            "verification",
            "risks",
            "evidence",
            "confidence",
            "insufficient_context",
        ):
            if key in row.result_json:
                data[key] = row.result_json[key]
    return data


def _source(session: Session, actor: User, project_id: UUID, source_id: UUID) -> GithubActivity:
    permissions.require_project_member(session, actor, project_id, write=False)
    row = session.scalar(
        select(GithubActivity).where(
            GithubActivity.id == source_id, GithubActivity.project_id == project_id
        )
    )
    if row is None:
        raise ApiError(404, "ACTIVITY_NOT_FOUND", "记录不存在。")
    return row


def _status_for_row(
    session: Session, row: GithubActivity, *, locale: str | None = None
) -> dict[str, Any]:
    loc = ai.normalize_locale(locale)
    src_type = source_type_for_locale(loc)
    payload = build_input(row, locale=loc)
    data = _base(row.id, payload, status="not_generated")
    if row.kind != "commit" or row.deleted:
        data["status"] = "unsupported"
        data["insufficient_context"] = _unsupported_context(loc)
        return data
    cached = session.scalar(
        select(ActivitySummary).where(
            ActivitySummary.source_type == src_type,
            ActivitySummary.source_id == row.id,
            ActivitySummary.source_revision == payload.source_revision,
            ActivitySummary.prompt_version == PROMPT_VERSION,
            ActivitySummary.input_hash == data["input_hash"],
        )
    )
    return _apply_row(data, cached)


def get_summary(
    session: Session,
    actor: User,
    project_id: UUID,
    source_id: UUID,
    *,
    locale: str | None = None,
) -> dict[str, Any]:
    return _status_for_row(session, _source(session, actor, project_id, source_id), locale=locale)


def list_summaries(
    session: Session,
    actor: User,
    project_id: UUID,
    source_ids: list[UUID],
    *,
    locale: str | None = None,
) -> list[dict[str, Any]]:
    permissions.require_project_member(session, actor, project_id, write=False)
    if len(source_ids) > 100:
        raise ApiError(422, "TOO_MANY_ACTIVITY_SUMMARIES", "一次最多读取 100 条摘要。")
    rows = session.scalars(
        select(GithubActivity).where(
            GithubActivity.project_id == project_id, GithubActivity.id.in_(source_ids)
        )
    ).all()
    by_id = {row.id: row for row in rows}
    missing = set(source_ids) - set(by_id)
    if missing:
        raise ApiError(404, "ACTIVITY_NOT_FOUND", "部分活动记录不存在。")
    return [_status_for_row(session, by_id[source_id], locale=locale) for source_id in source_ids]


def generate_summary(
    session: Session,
    actor: User,
    project_id: UUID,
    source_id: UUID,
    *,
    locale: str | None = None,
    provider: ai.AIProvider | None = None,
) -> dict[str, Any]:
    loc = ai.normalize_locale(locale)
    src_type = source_type_for_locale(loc)
    row = _source(session, actor, project_id, source_id)
    _hydrate_commit_detail(session, row)
    payload = build_input(row, locale=loc)
    data = _base(row.id, payload, status="not_generated")
    if row.kind != "commit" or row.deleted:
        data["status"] = "unsupported"
        data["insufficient_context"] = _unsupported_context(loc)
        return data
    digest = data["input_hash"]
    cached = session.scalar(
        select(ActivitySummary).where(
            ActivitySummary.source_type == src_type,
            ActivitySummary.source_id == row.id,
            ActivitySummary.source_revision == payload.source_revision,
            ActivitySummary.prompt_version == PROMPT_VERSION,
            ActivitySummary.input_hash == digest,
        )
    )
    if cached is not None and cached.status == "ready":
        return _apply_row(data, cached)
    if cached is None:
        cached = ActivitySummary(
            id=uuid4(),
            project_id=project_id,
            source_type=src_type,
            source_id=row.id,
            source_revision=payload.source_revision,
            prompt_version=PROMPT_VERSION,
            input_hash=digest,
        )
        session.add(cached)
    cached.status = "pending"
    cached.error_code = None
    session.flush()
    try:
        result = ai.summarize_activity(
            payload,
            provider=provider,
            usage=AIUsageContext(user_id=actor.id, project_id=project_id),
        )
    except ApiError as error:
        # 对瞬时模型超时/限流自动重试一次，提升自动摘要成功率
        if error.code == "AI_UNAVAILABLE" and provider is None:
            time.sleep(1.5)
            try:
                result = ai.summarize_activity(
                    payload,
                    provider=provider,
                    usage=AIUsageContext(user_id=actor.id, project_id=project_id),
                )
            except ApiError as retry_error:
                cached.status = "failed"
                cached.error_code = retry_error.code
                cached.result_json = None
                session.flush()
                return _apply_row(data, cached)
        else:
            cached.status = "failed"
            cached.error_code = error.code
            cached.result_json = None
            session.flush()
            return _apply_row(data, cached)
    cached.status = "ready"
    cached.result_json = result.model_dump(mode="json")
    cached.provider = result.provider
    cached.model = getattr(provider, "model", None) if provider is not None else None
    cached.is_placeholder = result.is_placeholder
    cached.needs_human_review = result.needs_human_review
    cached.generated_at = datetime.now(UTC)
    cached.error_code = None
    session.flush()
    return _apply_row(data, cached)


def generate_summary_isolated(
    session_factory,
    actor_id: UUID,
    project_id: UUID,
    source_id: UUID,
    *,
    locale: str | None = None,
    provider: ai.AIProvider | None = None,
) -> dict[str, Any]:
    """在外部 GitHub/OpenRouter HTTP 调用期间绝不占用数据库连接池连接。"""
    loc = ai.normalize_locale(locale)
    src_type = source_type_for_locale(loc)
    # 第 1 阶段（短事务）：校验权限、检查已有 ready 缓存、读取是否需要补拉 GitHub 文件差异
    with session_factory() as session:
        actor = session.get(User, actor_id)
        if actor is None:
            raise ApiError(401, "AUTH_REQUIRED", "用户会话无效。")
        row = _source(session, actor, project_id, source_id)
        if row.kind != "commit" or row.deleted:
            payload = build_input(row, locale=loc)
            data = _base(row.id, payload, status="unsupported")
            data["insufficient_context"] = _unsupported_context(loc)
            return data
        need_hydrate = not (
            isinstance(row.detail, dict) and row.detail.get("files_fetched") is True
        )
        hydrate_info: tuple[str, str, str, int] | None = None
        if need_hydrate:
            link = session.get(GithubRepoLink, row.link_id)
            if link is not None:
                hydrate_info = (link.owner, link.repo, row.external_id, link.installation_id)
        else:
            payload = build_input(row, locale=loc)
            data = _base(row.id, payload, status="not_generated")
            cached = session.scalar(
                select(ActivitySummary).where(
                    ActivitySummary.source_type == src_type,
                    ActivitySummary.source_id == row.id,
                    ActivitySummary.source_revision == payload.source_revision,
                    ActivitySummary.prompt_version == PROMPT_VERSION,
                    ActivitySummary.input_hash == data["input_hash"],
                )
            )
            if cached is not None and cached.status == "ready":
                return _apply_row(data, cached)

    # 第 2 阶段（无数据库连接）：按需补拉 GitHub 提交文件差异
    fetched_detail: tuple[list[dict[str, Any]], bool, dict[str, Any]] | None = None
    if hydrate_info is not None:
        settings = github.github_settings()
        if settings is not None:
            owner, repo, ext_id, installation_id = hydrate_info
            client = github.GithubClient(settings)
            try:
                commit_detail = client.commit_detail(owner, repo, ext_id, installation_id)
                if isinstance(commit_detail, dict):
                    fetched_detail = github_activity._commit_detail(commit_detail)
            except Exception:  # noqa: BLE001 - 按需补拉失败时退回现有提交信息
                fetched_detail = None
            finally:
                client.close()

    # 第 3 阶段（短事务）：落库补拉结果并标记 pending，随后立即归还数据库连接
    with session_factory() as session:
        row = session.scalar(
            select(GithubActivity).where(
                GithubActivity.id == source_id, GithubActivity.project_id == project_id
            )
        )
        if row is None:
            raise ApiError(404, "ACTIVITY_NOT_FOUND", "记录不存在。")
        if fetched_detail is not None:
            files, files_truncated, stats = fetched_detail
            merged = dict(row.detail) if isinstance(row.detail, dict) else {"sha": row.external_id}
            merged.update(
                {"files_fetched": True, "files": files, "files_truncated": files_truncated}
            )
            merged.update(stats)
            row.detail = merged
            session.flush()
        payload = build_input(row, locale=loc)
        data = _base(row.id, payload, status="not_generated")
        digest = data["input_hash"]
        cached = session.scalar(
            select(ActivitySummary).where(
                ActivitySummary.source_type == src_type,
                ActivitySummary.source_id == row.id,
                ActivitySummary.source_revision == payload.source_revision,
                ActivitySummary.prompt_version == PROMPT_VERSION,
                ActivitySummary.input_hash == digest,
            )
        )
        if cached is not None and cached.status == "ready":
            session.commit()
            return _apply_row(data, cached)
        if cached is None:
            cached = ActivitySummary(
                id=uuid4(),
                project_id=project_id,
                source_type=src_type,
                source_id=row.id,
                source_revision=payload.source_revision,
                prompt_version=PROMPT_VERSION,
                input_hash=digest,
            )
            session.add(cached)
        cached.status = "pending"
        cached.error_code = None
        summary_id = cached.id
        session.commit()

    # 第 4 阶段（无数据库连接）：调用 OpenRouter 生成结构化实现分析（含一次瞬时失败重试）
    result = None
    error_code: str | None = None
    try:
        result = ai.summarize_activity(
            payload,
            provider=provider,
            usage=AIUsageContext(user_id=actor_id, project_id=project_id),
        )
    except ApiError as error:
        if error.code == "AI_UNAVAILABLE" and provider is None:
            time.sleep(1.5)
            try:
                result = ai.summarize_activity(
                    payload,
                    provider=provider,
                    usage=AIUsageContext(user_id=actor_id, project_id=project_id),
                )
            except ApiError as retry_error:
                error_code = retry_error.code
        else:
            error_code = error.code

    # 第 5 阶段（短事务）：写入最终 ready / failed 状态并提交
    with session_factory() as session:
        cached = session.get(ActivitySummary, summary_id)
        if cached is None:
            return data
        if result is None:
            cached.status = "failed"
            cached.error_code = error_code or "AI_UNAVAILABLE"
            cached.result_json = None
        else:
            cached.status = "ready"
            cached.result_json = result.model_dump(mode="json")
            cached.provider = result.provider
            cached.model = getattr(provider, "model", None) if provider is not None else None
            cached.is_placeholder = result.is_placeholder
            cached.needs_human_review = result.needs_human_review
            cached.generated_at = datetime.now(UTC)
            cached.error_code = None
        session.commit()
        return _apply_row(data, cached)


def recent_unanalyzed_commit_ids(
    session: Session,
    project_id: UUID,
    *,
    limit: int = MAX_AUTO_SUMMARY_PER_SYNC,
    locale: str | None = None,
) -> list[UUID]:
    """返回尚未生成当前版本 ready 摘要的提交 ID（优先已关联证据的提交，再补最新提交）。"""
    from app.modules.c.models import Evidence, EvidenceSourceSnapshot

    src_type = source_type_for_locale(locale)

    source_id_expr = EvidenceSourceSnapshot.content_json["source_id"].as_string()
    linked_raw = session.scalars(
        select(source_id_expr)
        .join(Evidence, Evidence.id == EvidenceSourceSnapshot.evidence_id)
        .where(
            Evidence.project_id == project_id,
            Evidence.source_type == "github",
            EvidenceSourceSnapshot.version_no == 1,
        )
    ).all()
    linked_uuids: list[UUID] = []
    seen_linked: set[UUID] = set()
    for raw in linked_raw:
        if not isinstance(raw, str):
            continue
        try:
            uid = UUID(raw)
        except ValueError:
            continue
        if uid not in seen_linked:
            seen_linked.add(uid)
            linked_uuids.append(uid)

    linked_rows: list[GithubActivity] = []
    if linked_uuids:
        linked_rows = list(
            session.scalars(
                select(GithubActivity)
                .where(
                    GithubActivity.project_id == project_id,
                    GithubActivity.id.in_(linked_uuids),
                    GithubActivity.kind == "commit",
                    GithubActivity.deleted.is_(False),
                )
                .order_by(GithubActivity.occurred_at.desc())
            ).all()
        )

    recent_rows = list(
        session.scalars(
            select(GithubActivity)
            .where(
                GithubActivity.project_id == project_id,
                GithubActivity.kind == "commit",
                GithubActivity.deleted.is_(False),
            )
            .order_by(GithubActivity.occurred_at.desc())
            .limit(max(1, min(limit * 3, 60)))
        ).all()
    )

    rows: list[GithubActivity] = []
    seen_row_ids: set[UUID] = set()
    for row in [*linked_rows, *recent_rows]:
        if row.id not in seen_row_ids:
            seen_row_ids.add(row.id)
            rows.append(row)
    if not rows:
        return []
    existing = session.scalars(
        select(ActivitySummary).where(
            ActivitySummary.project_id == project_id,
            ActivitySummary.source_type == src_type,
            ActivitySummary.prompt_version == PROMPT_VERSION,
            ActivitySummary.source_id.in_([row.id for row in rows]),
        )
    ).all()
    cooldown_cutoff = datetime.now(UTC) - timedelta(minutes=_FAILED_RETRY_COOLDOWN_MINUTES)
    skip_ids: set[UUID] = set()
    for summary in existing:
        if summary.status in {"ready", "pending"}:
            skip_ids.add(summary.source_id)
        elif summary.status == "failed" and summary.updated_at is not None:
            upd = (
                summary.updated_at.astimezone(UTC)
                if summary.updated_at.tzinfo is not None
                else summary.updated_at.replace(tzinfo=UTC)
            )
            if upd >= cooldown_cutoff:
                skip_ids.add(summary.source_id)
    pending = [row.id for row in rows if row.id not in skip_ids]
    return pending[:limit]


def run_auto_summaries(
    project_id: UUID,
    actor_id: UUID,
    commit_ids: list[UUID],
    *,
    locale: str | None = None,
    session_factory=None,
    provider: ai.AIProvider | None = None,
    refresh_code_progress: bool = False,
) -> int:
    """后台并发为新同步的提交自动生成结构化 AI 功能分析（单条独立事务，失败不阻断其他提交）。"""
    if not commit_ids:
        return 0
    if provider is None:
        try:
            get_provider()
        except AIUnavailable:
            return 0

    if session_factory is None:
        from app.db.session import SessionLocal

        session_factory = SessionLocal

    def _process_one(source_id: UUID) -> bool:
        try:
            result = generate_summary_isolated(
                session_factory,
                actor_id,
                project_id,
                source_id,
                locale=locale,
                provider=provider,
            )
            return result.get("status") == "ready"
        except Exception as exc:  # noqa: BLE001 - 后台任务兜底，避免未捕获异常中断池
            logger.warning("auto summary failed for commit %s: %s", source_id, exc)
            return False

    targets = list(dict.fromkeys(commit_ids))[:MAX_AUTO_SUMMARY_PER_SYNC]
    if len(targets) == 1:
        generated = 1 if _process_one(targets[0]) else 0
    else:
        with ThreadPoolExecutor(max_workers=min(2, len(targets))) as pool:
            results = list(pool.map(_process_one, targets))
        generated = sum(1 for ok in results if ok)

    if refresh_code_progress and generated > 0:
        session = session_factory()
        try:
            from app.modules.b import code_progress_service

            actor = session.get(User, actor_id)
            code_progress_service.sync_task_code_progress(
                session,
                project_id,
                actor=actor,
                require_member_auth=False,
                recalculate=False,
                locale=locale,
            )
            session.commit()
        except Exception as exc:  # noqa: BLE001 - 刷新候选证据描述失败不阻断摘要结果
            session.rollback()
            logger.warning("refresh code progress after auto summaries failed: %s", exc)
        finally:
            session.close()

    return generated
