"""Reconcile original GitHub evidence references against A's synced activities."""

from collections import defaultdict
from contextlib import nullcontext
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Project, User
from app.modules.a.github_activity import DatabaseGithubActivityPort
from app.modules.c.activity_ports import ActivitySourceQuery, GithubActivityPort
from app.modules.c.evidence_service import append_source_change, content_hash
from app.modules.c.models import Evidence, EvidenceDecision, EvidenceSourceSnapshot


def _commit_immutable_core(source_payload: object) -> tuple[str, str, str, str] | None:
    """提取 Git commit 的不可变核心字段，忽略分支归属与延迟补全的文件差异元数据。"""
    if not isinstance(source_payload, dict):
        return None
    sha = str(source_payload.get("external_id") or source_payload.get("sha") or "").strip()
    if not sha:
        return None
    return (
        sha,
        str(source_payload.get("title") or "").strip(),
        str(source_payload.get("message") or "").strip(),
        str(source_payload.get("author_login") or "").strip(),
    )


def _sync_commit_metadata_only(session: Session, evidence: Evidence, item) -> bool:
    """不可变且仍存在的 GitHub commit 仅在分支/文件差异补全变化时不视为来源篡改。

    返回 True 表示已就地对齐元数据（无需触发 append_source_change）；
    若此前因分支/元数据变化被误标为 source_changed 的候选证据，也会自动自愈恢复。
    """
    if item.kind != "commit" or item.source.availability != "available":
        return False
    latest = session.scalar(
        select(EvidenceSourceSnapshot)
        .where(EvidenceSourceSnapshot.evidence_id == evidence.id)
        .order_by(EvidenceSourceSnapshot.version_no.desc())
        .limit(1)
    )
    if (
        latest is None
        or latest.source_identity != item.source.identity
        or not isinstance(latest.content_json, dict)
        or latest.content_json.get("availability") != "available"
    ):
        return False
    prev_core = _commit_immutable_core(latest.content_json.get("source"))
    curr_core = _commit_immutable_core(item.source.content)
    if prev_core is None or prev_core != curr_core:
        return False

    latest.source_revision = item.source.revision
    latest.content_hash = content_hash(
        {"availability": item.source.availability, "source": item.source.content}
    )
    latest.content_json = {
        "source_id": latest.content_json.get("source_id") or str(item.id),
        "availability": item.source.availability,
        "source": item.source.content,
    }
    if evidence.status == "candidate" and evidence.source_changed:
        last_decision = session.scalar(
            select(EvidenceDecision)
            .where(EvidenceDecision.evidence_id == evidence.id)
            .order_by(EvidenceDecision.created_at.desc(), EvidenceDecision.id.desc())
            .limit(1)
        )
        if last_decision is None or last_decision.decision == "source_changed":
            evidence.source_changed = False
    session.flush()
    return True


def _normalize_legacy_auto_snapshot(session: Session, evidence: Evidence, item) -> None:
    """升级旧版自动代码证据写入的裸 SHA/revision snapshot，避免与 commit:<sha> 冲突。"""
    prefix = f"{item.kind}:"
    if not item.source.identity.startswith(prefix):
        return
    latest = session.scalar(
        select(EvidenceSourceSnapshot)
        .where(EvidenceSourceSnapshot.evidence_id == evidence.id)
        .order_by(EvidenceSourceSnapshot.version_no.desc())
        .limit(1)
    )
    if (
        latest is None
        or latest.version_no != 1
        or ":" in latest.source_identity
        or latest.source_identity != latest.source_revision
        or not isinstance(latest.content_json, dict)
        or latest.content_json.get("source_id") != str(item.id)
    ):
        return
    legacy_source = latest.content_json.get("source")
    if not isinstance(legacy_source, dict) or "sha" not in legacy_source:
        return
    latest.source_identity = item.source.identity
    latest.source_revision = item.source.revision
    latest.content_hash = content_hash(
        {"availability": item.source.availability, "source": item.source.content}
    )
    latest.content_json = {
        "source_id": str(item.id),
        "availability": item.source.availability,
        "source": item.source.content,
    }
    session.flush()


def reconcile_github_evidence(session: Session, actor: User, project_id: UUID) -> None:
    """Run within A's authorized sync transaction, after all source changes are flushed."""
    # Evidence submission and manual checks use this same project lock.
    session.execute(select(Project.id).where(Project.id == project_id).with_for_update())
    source_id = EvidenceSourceSnapshot.content_json["source_id"].as_string()
    originals = session.execute(
        select(Evidence, source_id)
        .join(EvidenceSourceSnapshot, EvidenceSourceSnapshot.evidence_id == Evidence.id)
        .where(
            Evidence.project_id == project_id,
            Evidence.source_type == "github",
            EvidenceSourceSnapshot.version_no == 1,
        )
        .order_by(Evidence.id)
        .execution_options(populate_existing=True)
    )
    by_source = defaultdict(list)
    for evidence, activity_id in originals:
        if not isinstance(activity_id, str):
            continue
        try:
            source_uuid = UUID(activity_id)
        except ValueError:
            # An unmapped legacy snapshot cannot establish an upstream deletion.
            continue
        by_source[source_uuid].append(evidence)
    ids = list(by_source)
    port = GithubActivityPort(DatabaseGithubActivityPort(lambda: nullcontext(session)))
    # Also reconcile older evidence when its upstream revision changed before
    # the consumer was deployed. An absent row is not proof of deletion.
    for start in range(0, len(ids), 100):
        batch = tuple(ids[start : start + 100])
        records = port.query(
            project_id=project_id,
            actor_id=actor.id,
            source_type="github",
            query=ActivitySourceQuery(include_ids=batch, page_size=len(batch)),
        )
        for item in records.items:
            for evidence in by_source[item.id]:
                _normalize_legacy_auto_snapshot(session, evidence, item)
                if _sync_commit_metadata_only(session, evidence, item):
                    continue
                append_source_change(
                    session, evidence, actor.id, item.source, "GitHub 同步确认来源发生变化。"
                )
