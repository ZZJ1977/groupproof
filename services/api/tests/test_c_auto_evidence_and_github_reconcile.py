"""Tests for GitHub immutable commit reconciliation and 3-source auto evidence collection."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

import test_a_github_activity as upstream
import test_c_discussions as discussions
import test_c_evidence as evidence
from sqlalchemy import select

from app.modules.a import feishu_insights
from app.modules.a.models import ActivitySummary, FeishuMessage, GithubActivity
from app.modules.c.auto_evidence_service import auto_collect_project_evidence
from app.modules.c.files_models import FileVersion, LogicalFile
from app.modules.c.github_evidence import reconcile_github_evidence
from app.modules.c.integration_events import content_hash
from app.modules.c.models import (
    Evidence,
    EvidenceCriterion,
    EvidenceDecision,
    EvidenceSourceSnapshot,
)

db = discussions.db
scope = evidence.scope


def test_github_commit_branch_or_hydration_change_does_not_mark_source_changed(db, scope):
    actor = scope.users["author"]
    commit_sha = "1" * 40
    commit = upstream.commit(commit_sha, "feat: add oauth callback handler", login="dev1")
    network = upstream.FakeGithub([commit], [], [])
    upstream.sync(db, scope, network)

    act = db.scalar(
        select(GithubActivity).where(
            GithubActivity.project_id == scope.project.id,
            GithubActivity.external_id == commit_sha,
        )
    )
    assert act is not None

    from app.modules.a.github_activity import _record as build_gh_record

    canonical = build_gh_record(act, actor.id).source
    ev_id = uuid4()
    ev = Evidence(
        id=ev_id,
        project_id=scope.project.id,
        task_id=scope.task.id,
        author_id=actor.id,
        title="OAuth callback commit",
        description="Added callback handler",
        source_type="github",
        source_url=canonical.source_url,
        status="candidate",
        lock_version=0,
        source_changed=False,
    )
    db.add(ev)
    db.flush()
    db.add(EvidenceCriterion(evidence_id=ev_id, criterion_id=scope.criterion.id))
    db.add(
        EvidenceSourceSnapshot(
            evidence_id=ev_id,
            version_no=1,
            source_identity=canonical.identity,
            source_revision=canonical.revision,
            content_hash=content_hash(
                {"availability": canonical.availability, "source": canonical.content}
            ),
            content_json={
                "source_id": str(act.id),
                "availability": canonical.availability,
                "source": canonical.content,
            },
            captured_by=actor.id,
        )
    )
    db.flush()

    # Simulate branch merge + lazy diff hydration mutating derived commit metadata.
    act.detail = {
        **(act.detail or {}),
        "branch": "main",
        "branches": ["main", "develop", "feat/oauth"],
        "files_fetched": True,
        "files": [{"path": "app/auth.py", "status": "modified", "additions": 12, "deletions": 2}],
    }
    act.revision = "changed-derived-meta-revision"
    db.flush()

    reconcile_github_evidence(db, actor, scope.project.id)
    db.refresh(ev)
    assert ev.source_changed is False

    # Simulate a previously falsely-flagged candidate commit and verify self-healing.
    ev.source_changed = True
    db.add(
        EvidenceDecision(
            evidence_id=ev.id,
            actor_id=actor.id,
            decision="source_changed",
            resulting_status="candidate",
            reason="GitHub 同步确认来源发生变化。",
        )
    )
    db.flush()

    reconcile_github_evidence(db, actor, scope.project.id)
    db.refresh(ev)
    assert ev.source_changed is False


def test_auto_collect_project_evidence_collects_files_and_feishu_idempotently(db, scope):
    actor = scope.users["author"]
    now = datetime.now(UTC)

    # Give the task a clear title matching both file and Feishu insight.
    scope.task.title = "B3 项目资料与鉴权接口设计"
    db.flush()

    # 1. Seed a registered official project file matching the task.
    lf = LogicalFile(
        id=uuid4(),
        project_id=scope.project.id,
        name="B3 鉴权接口设计文档.pdf",
        name_key="b3 鉴权接口设计文档.pdf",
        category="documents",
        latest_version_no=1,
        official_version_no=1,
        lock_version=1,
        created_by=actor.id,
        created_at=now,
        updated_at=now,
    )
    db.add(lf)
    db.flush()
    fv = FileVersion(
        id=uuid4(),
        file_id=lf.id,
        version_no=1,
        receipt_id=uuid4(),
        original_name="B3_auth_design_v1.pdf",
        extension="pdf",
        mime_type="application/pdf",
        size_bytes=2048,
        content_hash="a" * 64,
        storage_provider="local",
        storage_object_id="obj/b3-auth-v1.pdf",
        storage_revision="rev-1",
        uploaded_by=actor.id,
        created_at=now,
    )
    db.add(fv)

    # 2. Seed a real Feishu message + cached AI collaboration insight linked to T-001.
    msg = FeishuMessage(
        id=uuid4(),
        project_id=scope.project.id,
        chat_id="oc_demo_group_001",
        message_id="om_demo_msg_001",
        sender_open_id="ou_author_001",
        sender_type="user",
        msg_type="text",
        text="大家确认一下 T-001 鉴权接口字段，前后端按 v2 方案冻结。",
        content_hash="b" * 64,
        version_no=1,
        occurred_at=now,
        synced_at=now,
        deleted=False,
    )
    db.add(msg)
    db.flush()

    insight_summary = ActivitySummary(
        id=uuid4(),
        project_id=scope.project.id,
        source_type=feishu_insights.SOURCE_TYPE,
        source_id=scope.project.id,
        source_revision=f"msgs:1:{msg.id}",
        prompt_version=feishu_insights.PROMPT_VERSION,
        input_hash="c" * 64,
        status="ready",
        result_json={
            "overview": "团队确认了鉴权接口契约。",
            "items": [
                {
                    "title": "确认鉴权接口字段并冻结契约",
                    "category": "decision",
                    "status": "completed",
                    "summary": "前后端达成一致并冻结鉴权接口字段命名。",
                    "judgment_basis": "成员在群内明确确认 v2 方案。",
                    "confirmed_count": 2,
                    "confidence": 0.92,
                    "task_codes": ["T-001"],
                    "message_ids": [str(msg.id)],
                }
            ],
        },
        provider="openrouter",
        model="deepseek/deepseek-v3.2",
        is_placeholder=False,
        needs_human_review=True,
        generated_at=now,
    )
    db.add(insight_summary)
    db.flush()

    first = auto_collect_project_evidence(db, actor, scope.project.id)
    assert first["file_created"] == 1
    assert first["feishu_created"] == 1
    assert first["total_created"] >= 2

    evidences = list(
        db.scalars(
            select(Evidence).where(
                Evidence.project_id == scope.project.id,
                Evidence.task_id == scope.task.id,
            )
        ).all()
    )
    source_types = {ev.source_type for ev in evidences}
    assert "file" in source_types
    assert "feishu" in source_types

    # Re-running auto-collect must be strictly idempotent (no duplicate candidate evidence).
    second = auto_collect_project_evidence(db, actor, scope.project.id)
    assert second["file_created"] == 0
    assert second["feishu_created"] == 0
    assert second["total_created"] == 0
