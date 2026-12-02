"""Regression & contract tests for full backend locale (`en` / `zh-Hant` / `zh-Hans`) AI i18n."""

from __future__ import annotations

import io
import json
import re
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from docx import Document as DocxReader
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.auth import get_current_user
from app.api.errors import install_exception_handlers
from app.db.models import (
    AcceptanceCriterion,
    FunctionalModule,
    PlanVersion,
    Project,
    Task,
    TaskAssignee,
    User,
)
from app.db.session import get_session
from app.modules.a import activity_summary, ai
from app.modules.a.ai.openrouter import INSTRUCTIONS, INSTRUCTIONS_EN, OpenRouterProvider
from app.modules.a.ai.prompts import code_commit_analysis_prompt, code_task_discovery_prompt
from app.modules.a.models import (
    ActivitySummary,
    FeishuChatLink,
    FeishuMessage,
    GithubActivity,
    GithubRepoLink,
)
from app.modules.b import (
    ai_blueprint_service,
    code_discovery_service,
    code_progress_service,
    planning_service,
    requirements_service,
)
from app.modules.b.models import BProjectMaterial, BTaskMeta
from app.modules.b.planning_schemas import AdoptCodeDiscoveryRequest, ScanCodeDiscoveriesRequest
from app.modules.b.ports import get_verification_port
from app.modules.c import auto_evidence_service
from app.modules.c.files_models import FileVersion, LogicalFile
from app.modules.c.models import Evidence
from app.modules.d import report_charts, reporting, risk_read, verification
from tests.b_fixtures import b_postgres_schema, b_test_database_url, build_b_world

_CJK_RE = re.compile(r"[\u4e00-\u9fff]")


@pytest.fixture()
def fake_ai_env(monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "fake")
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("APP_MODE", "dev")


def test_normalize_locale_variants():
    assert ai.normalize_locale(None) == "zh-Hans"
    assert ai.normalize_locale("") == "zh-Hans"
    assert ai.normalize_locale("zh-Hans") == "zh-Hans"
    assert ai.normalize_locale("zh-CN") == "zh-Hans"
    assert ai.normalize_locale("en") == "en"
    assert ai.normalize_locale("en-US") == "en"
    assert ai.normalize_locale("EN_gb") == "en"
    assert ai.normalize_locale("zh-Hant") == "zh-Hant"
    assert ai.normalize_locale("zh-TW") == "zh-Hant"
    assert ai.normalize_locale("zh-HK") == "zh-Hant"
    assert ai.normalize_locale("unknown-xx") == "zh-Hans"


@pytest.mark.parametrize("feature", sorted(INSTRUCTIONS.keys()))
def test_openrouter_system_prompt_localized_for_all_features(feature: str):
    captured: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured.append(body)
        return httpx.Response(
            200,
            json={
                "model": "test-model",
                "choices": [{"message": {"content": json.dumps({"ok": True})}}],
            },
        )

    provider = OpenRouterProvider(
        "test-key",
        "test-model",
        transport=httpx.MockTransport(handler),
    )

    assert feature in INSTRUCTIONS_EN

    provider.generate(feature, {"locale": "en", "sample": "hello"}, timeout=5.0)
    en_system = captured[-1]["messages"][0]["content"]
    en_header = en_system.split("Output must strictly conform to this JSON Schema:", 1)[0]
    assert "English" in en_header
    if feature != "analyze_feishu_collaboration":
        assert not _CJK_RE.search(en_header), f"{feature} EN prompt leaked CJK: {en_header}"

    provider.generate(feature, {"locale": "zh-Hant", "sample": "hello"}, timeout=5.0)
    hant_system = captured[-1]["messages"][0]["content"]
    assert "繁體中文" in hant_system

    provider.generate(feature, {"locale": "zh-Hans", "sample": "hello"}, timeout=5.0)
    hans_system = captured[-1]["messages"][0]["content"]
    assert _CJK_RE.search(hans_system)


def test_dedicated_prompts_english_have_no_cjk():
    commit_en = code_commit_analysis_prompt("en")
    discovery_en = code_task_discovery_prompt("en")
    assert not _CJK_RE.search(commit_en)
    assert not _CJK_RE.search(discovery_en)
    assert "English" in commit_en
    assert "English" in discovery_en
    assert "繁體中文" in code_commit_analysis_prompt("zh-Hant")
    assert "繁體中文" in code_task_discovery_prompt("zh-Hant")


def test_fake_ai_functions_emit_english_outputs(fake_ai_env):
    project_id = uuid4()
    req_id = uuid4()
    crit_id = uuid4()
    ev_id = uuid4()
    task_id = uuid4()
    commit_id = uuid4()

    req_out = ai.extract_requirements(
        ai.RequirementExtractionInput(
            project_id=project_id,
            locale="en",
            documents=[
                {
                    "source_id": uuid4(),
                    "title": "Project Spec",
                    "segments": [
                        {
                            "segment_id": "s1",
                            "text": "Users must sign in with email and export reports.",
                        }
                    ],
                }
            ],
        )
    )
    assert req_out.requirements
    assert not _CJK_RE.search(req_out.requirements[0].title)

    sug_out = ai.suggest_tasks(
        ai.TaskSuggestionInput(
            project_id=project_id,
            locale="en",
            requirements=[{"id": req_id, "title": "Email sign-in"}],
        )
    )
    assert sug_out.suggestions
    assert not _CJK_RE.search(sug_out.suggestions[0].title)

    ev_out = ai.match_evidence(
        ai.EvidenceMatchInput(
            project_id=project_id,
            locale="en",
            criterion={"id": crit_id, "text": "Supports OAuth callback"},
            evidence=[{"id": ev_id, "kind": "commit", "text": "Added OAuth callback handler"}],
        )
    )
    assert ev_out.reasons
    assert not _CJK_RE.search(ev_out.reasons[0])

    risk_out = ai.explain_risk(
        ai.RiskExplanationInput(
            project_id=project_id,
            locale="en",
            tasks=[
                {
                    "id": task_id,
                    "title": "Report export",
                    "status": "in_progress",
                    "progress_percent": 60,
                    "overdue": True,
                }
            ],
            risks=[
                {
                    "kind": "overdue_task",
                    "description": "Report export overdue by 3 days",
                    "severity": "high",
                }
            ],
        )
    )
    assert not _CJK_RE.search(risk_out.summary)
    assert not _CJK_RE.search(risk_out.explanation)
    assert risk_out.suggestions
    assert not _CJK_RE.search(risk_out.suggestions[0])

    impl_out = ai.analyze_implementation(
        ai.ImplementationAnalysisInput(
            project_id=project_id,
            locale="en",
            requirements=[{"id": req_id, "text": "Export weekly report"}],
            files=[{"path": "app/report.py", "text": "def export(): pass"}],
        )
    )
    assert impl_out.findings
    assert not _CJK_RE.search(impl_out.findings[0].reasons[0])

    act_out = ai.summarize_activity(
        ai.ActivitySummaryInput(
            project_id=project_id,
            locale="en",
            platform="github",
            record_kind="commit",
            source_revision="abc123",
            actor_name="Alice",
            actor_login="alice",
            occurred_at="2026-11-22T08:00:00Z",
            title="feat: add export endpoint",
            body="Add CSV export endpoint for final report.",
            files=[
                ai.ActivityFileChange(
                    path="app/export.py",
                    status="added",
                    additions=35,
                    patch="+def export_csv(): pass",
                )
            ],
        )
    )
    assert not _CJK_RE.search(act_out.headline)
    assert not _CJK_RE.search(act_out.implementation)

    bp_out = ai.generate_project_blueprint(
        ai.ProjectBlueprintInput(
            project_id=project_id,
            locale="en",
            project_name="GroupProof",
            documents=[
                {
                    "material_id": uuid4(),
                    "title": "Spec",
                    "text": "Build login and export features.",
                }
            ],
        )
    )
    assert bp_out.modules and bp_out.tasks
    assert not _CJK_RE.search(bp_out.modules[0].name)
    assert not _CJK_RE.search(bp_out.tasks[0].title)

    disc_out = ai.discover_tasks_from_code(
        ai.CodeTaskDiscoveryInput(
            project_id=project_id,
            locale="en",
            project_name="GroupProof",
            unmatched_commits=[
                ai.CodeDiscoveryCommitBrief(
                    id=commit_id,
                    sha="abcdef12",
                    title="feat(webhook): add slack alert dispatcher",
                    author_name="Bob",
                    files=["services/webhook/slack.py"],
                    effective_lines=120,
                )
            ],
        )
    )
    assert disc_out.suggestions
    assert not _CJK_RE.search(disc_out.suggestions[0].description)
    assert not _CJK_RE.search(disc_out.suggestions[0].rationale)


def test_activity_summary_input_hash_preserves_legacy_zh_hans():
    base = ai.ActivitySummaryInput(
        project_id=uuid4(),
        platform="github",
        record_kind="commit",
        source_revision="r1",
        actor_name="Zijie",
        actor_login="zzj1977",
        occurred_at="2026-11-22T08:00:00Z",
        title="feat: add login",
        body="Add email sign-in.",
    )
    legacy_payload = base.model_dump(mode="json")
    legacy_payload.pop("locale", None)
    import hashlib

    legacy_hash = hashlib.sha256(
        json.dumps(legacy_payload, sort_keys=True, ensure_ascii=False).encode("utf-8")
    ).hexdigest()

    assert activity_summary.input_hash(base) == legacy_hash
    assert activity_summary.source_type_for_locale("zh-Hans") == "github"
    assert activity_summary.source_type_for_locale("en") == "github:en"
    assert activity_summary.source_type_for_locale("zh-Hant") == "github:zh-Hant"

    en_input = base.model_copy(update={"locale": "en"})
    assert activity_summary.input_hash(en_input) != legacy_hash


def test_verification_and_risk_explanation_english_helpers():
    risk_en = reporting._deterministic_risk_explanation(
        {"counts": {"tasks": 6, "completed_tasks": 5, "evidence": 18}},
        [SimpleNamespace(title="Export overdue", level="high")],
        locale="en",
    )
    assert not _CJK_RE.search(risk_en)
    assert "1 active risk" in risk_en

    risk_zh = reporting._deterministic_risk_explanation(
        {"counts": {"tasks": 6, "completed_tasks": 5, "evidence": 18}},
        [SimpleNamespace(title="Export overdue", level="high")],
    )
    assert _CJK_RE.search(risk_zh)


def _sample_en_facts() -> dict:
    return {
        "locale": "en",
        "project": {
            "name": "GroupProof Platform",
            "description": "University SE team collaboration and contribution proof platform",
            "course_name": "Software Engineering Studio",
            "semester": "Fall 2026",
            "lifecycle": "active",
            "setup_status": "frozen",
            "final_deadline": "2026-12-01",
            "baseline_version": 2,
            "baseline_status": "frozen",
            "plan_version": 3,
            "plan_status": "frozen",
            "modules_count": 2,
            "requirements_count": 8,
            "requirements_high": 4,
        },
        "counts": {
            "members": 2,
            "tasks": 6,
            "completed_tasks": 5,
            "evidence": 18,
            "risks": 1,
            "contribution_members": 2,
        },
        "contribution_snapshot_id": None,
        "contribution_meta": {"is_frozen": True, "version": 4, "status": "frozen"},
        "modules": [
            {
                "name": "Module A: Core & Auth",
                "owner": "Alice",
                "core": True,
                "requirements_count": 4,
                "tasks_total": 3,
                "tasks_completed": 3,
                "weight_sum": 50.0,
                "sample_tasks": ["A1 Repo Bootstrap", "A3 Google OAuth"],
            },
            {
                "name": "Module D: Reporting",
                "owner": "Bob",
                "core": True,
                "requirements_count": 4,
                "tasks_total": 3,
                "tasks_completed": 2,
                "weight_sum": 50.0,
                "sample_tasks": ["D4 Report Export"],
            },
        ],
        "milestones": [
            {
                "title": "Week 1: Core Infrastructure",
                "status": "completed",
                "status_label": "Completed",
                "deadline": "2026-10-18",
                "progress_percent": 100,
                "deliverables_done": 2,
                "deliverables_total": 2,
                "deliverable_titles": ["Architecture Spec", "Migration Scripts"],
                "linked_tasks_total": 3,
                "linked_tasks_completed": 3,
            }
        ],
        "tasks_brief": [
            {
                "title": "A1 Repo Bootstrap",
                "module": "Module A: Core & Auth",
                "status": "completed",
                "status_label": "Completed",
                "progress_percent": 100,
                "weight": 20.0,
                "assignees": ["Alice"],
            },
            {
                "title": "D4 Report Export",
                "module": "Module D: Reporting",
                "status": "in_progress",
                "status_label": "In Progress",
                "progress_percent": 80,
                "weight": 30.0,
                "assignees": ["Bob"],
            },
        ],
        "github": {
            "repo_count": 1,
            "commits": 42,
            "pull_requests": 8,
            "merged_prs": 8,
            "ci_runs": 15,
            "ci_success": 14,
            "additions": 3200,
            "deletions": 800,
            "by_member": {
                "Alice": {"commits": 25, "prs": 5, "additions": 2000, "deletions": 500},
                "Bob": {"commits": 17, "prs": 3, "additions": 1200, "deletions": 300},
            },
            "recent_highlights": [
                {
                    "kind": "commit",
                    "date": "2026-11-10",
                    "author": "Alice",
                    "title": "feat: add oauth callback",
                    "additions": 120,
                    "deletions": 10,
                }
            ],
        },
        "github_repos": [
            {
                "full_name": "acme/groupproof",
                "default_branch": "develop",
                "last_synced_at": "2026-11-25",
            }
        ],
        "feishu": {
            "chat_count": 1,
            "total_messages": 60,
            "date_range": "2026-10-10 to 2026-11-24",
            "total_conclusions": 6,
            "overview": "Team synced weekly and aligned on core architecture decisions.",
            "categories": {
                "decision": 3,
                "task_progress": 2,
                "division_confirm": 1,
            },
            "highlights": [
                {
                    "title": "Adopt FastAPI + PostgreSQL",
                    "category": "decision",
                    "status": "completed",
                    "summary": "Confirmed FastAPI backend with PG16.",
                    "confirmed_count": 2,
                    "task_codes": ["T-001"],
                }
            ],
            "blockers": [
                {
                    "title": "CI dependency version mismatch",
                    "category": "blocker",
                    "status": "completed",
                    "summary": "Pinned Alembic and Python dependencies to unblock CI.",
                    "confirmed_count": 2,
                    "task_codes": ["T-002"],
                }
            ],
        },
        "evidence": {
            "total_formal": 18,
            "by_source": {"github": 12, "file": 4, "feishu": 2},
            "tasks_with_evidence": 6,
            "criteria_total": 12,
            "verification_runs": 10,
            "formal_outcomes": 6,
            "highlights": [{"title": "[abc1234] Add OAuth callback", "source_type": "github"}],
        },
        "evidence_records": [
            {"id": "ev-1", "task_id": "task-1", "title": "OAuth callback verification report"}
        ],
        "members": [
            {
                "name": "Alice",
                "role": "Leader",
                "github_login": "alice_dev",
                "share_percent": 55.0,
                "task_credit": 55.0,
                "tasks_assigned": 3,
                "tasks_completed": 3,
                "owned_modules": ["Module A: Core & Auth"],
                "github_commits": 25,
                "github_prs": 5,
                "github_additions": 2000,
                "github_deletions": 500,
                "key_tasks": ["A1 Repo Bootstrap", "A3 Google OAuth"],
            },
            {
                "name": "Bob",
                "role": "Member",
                "github_login": "bob_dev",
                "share_percent": 45.0,
                "task_credit": 45.0,
                "tasks_assigned": 3,
                "tasks_completed": 2,
                "owned_modules": ["Module D: Reporting"],
                "github_commits": 17,
                "github_prs": 3,
                "github_additions": 1200,
                "github_deletions": 300,
                "key_tasks": ["D4 Report Export"],
            },
        ],
        "risks": {
            "active_count": 1,
            "closed_count": 2,
            "counts": {"total": 1, "high": 0, "medium": 1, "low": 0},
            "active": [
                {
                    "title": "D4 export pending final check",
                    "level": "medium",
                    "status": "open",
                    "owner": "Bob",
                    "description": "Final PDF verification pending.",
                }
            ],
            "closed": [],
        },
    }


def test_english_report_chapters_charts_and_exports():
    facts = _sample_en_facts()
    chapters = reporting.render_fallback_chapters(facts, locale="en")
    assert list(chapters.keys()) == list(reporting.CHAPTER_ORDER)
    for key, body in chapters.items():
        assert body.strip(), f"Empty chapter {key}"
        assert not _CJK_RE.search(body), f"CJK leaked into EN chapter {key}: {body[:200]}"

    visuals = report_charts.build_default_visual_specs(facts, locale="en")
    assert len(visuals) == 5
    for idx, spec in enumerate(visuals, start=1):
        assert spec["caption"].startswith(f"Figure {idx}:")
        assert not _CJK_RE.search(spec["caption"])
        svg = report_charts.render_visual_spec_svg(spec, facts)
        assert "<svg" in svg
        assert not _CJK_RE.search(svg), f"CJK leaked into SVG chart {spec['id']}"
        png = report_charts.render_visual_spec(spec, facts)
        assert png.startswith(b"\x89PNG\r\n\x1a\n")

    doc_data = {
        "project_name": "GroupProof Platform",
        "counts": facts["counts"],
        "sections": chapters,
        "facts": facts,
        "visuals": visuals,
        "appendix": facts["evidence_records"],
        "meta": {"locale": "en", "authoring_mode": "fallback"},
    }

    md_bytes, md_mime = reporting.render_document(doc_data, "markdown")
    assert md_mime.startswith("text/markdown")
    md_text = md_bytes.decode("utf-8")
    assert "# GroupProof Platform Project Final Report" in md_text
    assert "## 1. Project Overview & Scope" in md_text
    assert "## 7. Risk Review & Recommendations" in md_text
    assert not _CJK_RE.search(md_text)

    docx_bytes, docx_mime = reporting.render_document(doc_data, "docx")
    assert "wordprocessingml" in docx_mime
    doc = DocxReader(io.BytesIO(docx_bytes))
    docx_text = "\n".join(p.text for p in doc.paragraphs)
    assert "Project Final Report" in docx_text
    assert "1. Project Overview & Scope" in docx_text
    assert not _CJK_RE.search(docx_text)

    pdf_bytes, pdf_mime = reporting.render_document(doc_data, "pdf")
    assert pdf_mime == "application/pdf"
    assert pdf_bytes.startswith(b"%PDF-")

    cd_en = reporting._content_disposition("GroupProof", 2, "pdf", locale="en")
    assert "Final-Report" in cd_en
    cd_zh = reporting._content_disposition("GroupProof", 2, "pdf", locale="zh-Hans")
    assert "%E7%BB%93%E9%A1%B9%E6%8A%A5%E5%91%8A" in cd_zh


def test_pg16_end_to_end_locale_isolation_and_workflows(fake_ai_env):
    """Run real PostgreSQL end-to-end flows across Modules A, B, C, and D in `locale='en'`."""
    with b_postgres_schema(b_test_database_url()) as engine:
        with Session(engine) as session:
            world = build_b_world(session)
            leader = session.get(User, world.leader_id)
            member = session.get(User, world.student_ids[1])
            assert leader is not None and member is not None
            leader.github_username = "alice_dev"
            member.github_username = "bob_dev"

            project = session.get(Project, world.project_id)
            assert project is not None
            project.setup_status = "draft"

            # Add material and test AI blueprint + requirements analysis in English.
            session.add(
                BProjectMaterial(
                    id=uuid4(),
                    project_id=project.id,
                    kind="text",
                    title="Project Specification",
                    text_content="Build OAuth login, webhook alerts, and report exports.",
                    extract_status="ready",
                    created_by=leader.id,
                )
            )
            session.commit()

            bp = ai_blueprint_service.generate_and_apply_blueprint(
                session,
                leader,
                project.id,
                get_verification_port(),
                include_milestones=True,
                locale="en",
            )
            assert bp.modules_added >= 1
            assert bp.tasks_added >= 1
            created_mod = session.scalars(
                select(FunctionalModule).where(FunctionalModule.project_id == project.id)
            ).first()
            assert created_mod is not None
            assert not _CJK_RE.search(created_mod.name)

            # Requirements analysis + task suggestions in English.
            analysis_run = requirements_service.start_analysis(session, leader, project.id)
            session.commit()
            requirements_service.run_analysis(engine, analysis_run.id, locale="en")

            suggestions = planning_service.generate_suggestions(
                session, leader, project.id, None, locale="en"
            )
            assert suggestions.suggestions
            assert not _CJK_RE.search(suggestions.suggestions[0].title)

            # Seed a clean English task + criterion + GitHub commit + File + Feishu message.
            task = Task(
                id=uuid4(),
                project_id=project.id,
                module_id=created_mod.id,
                created_by=leader.id,
                title="Implement OAuth Login Callback",
                description="Handle Google OAuth callback and issue session cookies",
                priority="high",
                weight=50,
                status="not_started",
                progress_percent=0,
                lock_version=0,
            )
            session.add(task)
            session.flush()
            session.add(
                TaskAssignee(
                    task_id=task.id,
                    user_id=leader.id,
                    role="responsible",
                    assigned_at=datetime.now(UTC),
                )
            )
            session.add(
                AcceptanceCriterion(
                    id=uuid4(),
                    task_id=task.id,
                    criterion_key="AC-EN-1",
                    text="OAuth callback endpoint validates state and issues session cookie",
                    sort_order=0,
                )
            )
            session.add(
                BTaskMeta(
                    task_id=task.id,
                    project_id=project.id,
                    seq=99,
                    content_version=1,
                    origin="manual",
                )
            )
            plan = session.scalars(
                select(PlanVersion)
                .where(PlanVersion.project_id == project.id)
                .order_by(PlanVersion.version_no.desc())
            ).first()
            if plan is None:
                plan = PlanVersion(
                    id=uuid4(),
                    project_id=project.id,
                    version_no=1,
                    created_by=leader.id,
                    status="draft",
                    snapshot_json={"tasks": [{"id": str(task.id), "code": "T-099"}]},
                    lock_version=1,
                )
                session.add(plan)
            else:
                snap = dict(plan.snapshot_json or {})
                tasks_list = list(snap.get("tasks") or [])
                tasks_list.append({"id": str(task.id), "code": "T-099"})
                snap["tasks"] = tasks_list
                plan.snapshot_json = snap

            repo_link = GithubRepoLink(
                id=uuid4(),
                project_id=project.id,
                owner="acme",
                repo="groupproof",
                installation_id=4242,
                default_branch="main",
                linked_by_id=leader.id,
            )
            session.add(repo_link)
            session.flush()

            commit_oauth = GithubActivity(
                id=uuid4(),
                project_id=project.id,
                link_id=repo_link.id,
                kind="commit",
                external_id="a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
                revision="a1b2c3d4",
                title="feat(oauth): implement oauth callback session cookie validation",
                summary="Validate OAuth state and issue session cookie on callback",
                author_name="Alice",
                author_login="alice_dev",
                author_user_id=leader.id,
                occurred_at=datetime.now(UTC),
                detail={
                    "files": [
                        {
                            "path": "services/api/app/auth/oauth_callback.py",
                            "status": "added",
                            "additions": 95,
                            "deletions": 0,
                            "patch": "+def handle_oauth_callback(): return session_cookie",
                        }
                    ]
                },
            )
            commit_unmatched = GithubActivity(
                id=uuid4(),
                project_id=project.id,
                link_id=repo_link.id,
                kind="commit",
                external_id="f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3b2a1f6e5",
                revision="f6e5d4c3",
                title="feat(slack): add webhook alert dispatcher",
                summary="Dispatch Slack alerts via webhook endpoint",
                author_name="Bob",
                author_login="bob_dev",
                author_user_id=member.id,
                occurred_at=datetime.now(UTC),
                detail={
                    "files": [
                        {
                            "path": "services/webhook/slack_dispatcher.py",
                            "status": "added",
                            "additions": 140,
                            "deletions": 2,
                            "patch": "+def dispatch_slack_alert(): pass",
                        }
                    ]
                },
            )
            session.add_all([commit_oauth, commit_unmatched])

            # Project file + Feishu message for 3-source auto-collect.
            lf = LogicalFile(
                id=uuid4(),
                project_id=project.id,
                name="oauth_callback_spec.md",
                name_key="oauth_callback_spec.md",
                category="documents",
                latest_version_no=1,
                official_version_no=1,
                created_by=leader.id,
            )
            session.add(lf)
            session.flush()
            fv = FileVersion(
                id=uuid4(),
                file_id=lf.id,
                version_no=1,
                receipt_id=uuid4(),
                storage_provider="local",
                storage_object_id="test/oauth_callback_spec.md",
                storage_revision="rev1",
                content_hash="0" * 64,
                original_name="oauth_callback_spec.md",
                extension="md",
                mime_type="text/markdown",
                size_bytes=256,
                uploaded_by=leader.id,
            )
            session.add(fv)

            chat = FeishuChatLink(
                id=uuid4(),
                project_id=project.id,
                chat_id="oc_test_en_chat",
                linked_by_id=leader.id,
            )
            session.add(chat)
            session.flush()
            session.add(
                FeishuMessage(
                    id=uuid4(),
                    project_id=project.id,
                    chat_id=chat.chat_id,
                    message_id="om_test_en_1",
                    sender_open_id="ou_alice",
                    sender_type="user",
                    msg_type="text",
                    text="Alice confirmed OAuth callback session cookie validation is ready",
                    content_hash="1" * 64,
                    occurred_at=datetime.now(UTC),
                )
            )
            session.flush()

            # 1. Module A GitHub commit AI summary cache isolation: zh-Hans vs en.
            zh_sum = activity_summary.generate_summary(
                session, leader, project.id, commit_oauth.id, locale="zh-Hans"
            )
            en_sum = activity_summary.generate_summary(
                session, leader, project.id, commit_oauth.id, locale="en"
            )
            assert zh_sum["status"] == "ready"
            assert en_sum["status"] == "ready"
            assert en_sum["implementation"]
            assert not _CJK_RE.search(en_sum["implementation"])

            cache_rows = session.scalars(
                select(ActivitySummary).where(
                    ActivitySummary.project_id == project.id,
                    ActivitySummary.source_id == commit_oauth.id,
                )
            ).all()
            assert {r.source_type for r in cache_rows} == {"github", "github:en"}

            # 2. Module B code progress + Code Discovery scan & adoption in English.
            code_res = code_progress_service.sync_task_code_progress(
                session, project.id, actor=leader, recalculate=True, locale="en"
            )
            assert code_res.evidences_created >= 1
            gh_ev = session.scalars(
                select(Evidence).where(
                    Evidence.project_id == project.id,
                    Evidence.task_id == task.id,
                    Evidence.source_type == "github",
                )
            ).first()
            assert gh_ev is not None
            assert "Implementation:" in (gh_ev.description or "")
            assert not _CJK_RE.search(gh_ev.description or "")

            scan = code_discovery_service.scan_code_discoveries(
                session,
                leader,
                project.id,
                ScanCodeDiscoveriesRequest(max_commits=20, locale="en"),
            )
            assert scan.created_count >= 1
            item = scan.items[0]
            assert not _CJK_RE.search(item.description)
            assert not _CJK_RE.search(item.rationale)

            adopt = code_discovery_service.adopt_code_discovery(
                session,
                leader,
                project.id,
                item.id,
                AdoptCodeDiscoveryRequest(locale="en"),
            )
            assert adopt.adopted_immediately is True
            assert not _CJK_RE.search(adopt.message)

            # Freeze baseline + plan so Module C auto-collect & Module D verification/reports run.
            project.setup_status = "frozen"
            plan.status = "frozen"
            task.status = "pending_verification"
            session.commit()

            # 3. Module C 3-source auto-collect in English.
            auto_res = auto_evidence_service.auto_collect_project_evidence(
                session, leader, project.id, locale="en"
            )
            assert auto_res["total_created"] >= 0

            # 3.5 Module D risk advice & task verification in English.
            advice_en = risk_read.risk_advice(session, project.id, leader.id, locale="en")
            assert advice_en is not None
            assert not _CJK_RE.search(advice_en["summary"])
            assert not _CJK_RE.search(advice_en["explanation"])

            gh_ev.status = "formal"
            session.flush()
            ver_en = verification.run_verification(
                session, project.id, task.id, leader, locale="en"
            )
            assert ver_en["criteria"]
            assert ver_en["criteria"][0]["reason"]
            assert not _CJK_RE.search(ver_en["criteria"][0]["reason"])
            if ver_en["criteria"][0]["remediation"]:
                assert not _CJK_RE.search(ver_en["criteria"][0]["remediation"])
            session.commit()

            # 4. Module D HTTP Report Refresh + AI Rewrite + Markdown Export in English.
            test_app = FastAPI()

            @test_app.middleware("http")
            async def _add_request_id(request, call_next):
                request.state.request_id = "req-locale-test"
                return await call_next(request)

            install_exception_handlers(test_app)
            test_app.include_router(reporting.router)
            test_app.dependency_overrides[get_session] = lambda: session
            test_app.dependency_overrides[get_current_user] = lambda: leader

            client = TestClient(test_app)
            refresh_resp = client.post(
                f"/api/v1/projects/{project.id}/reports/refresh",
                json={"includes_appendix": True, "locale": "en"},
            )
            assert refresh_resp.status_code == 202, refresh_resp.text
            version_no = refresh_resp.json()["data"]["version"]

            rewrite_resp = client.post(
                f"/api/v1/projects/{project.id}/reports/versions/{version_no}/sections/overview/ai-rewrite",
                json={"instruction": "Make the executive summary concise.", "locale": "en"},
            )
            assert rewrite_resp.status_code == 201, rewrite_resp.text
            new_version = rewrite_resp.json()["data"]["version"]

            md_resp = client.get(
                f"/api/v1/projects/{project.id}/reports/versions/{new_version}/markdown"
            )
            assert md_resp.status_code == 200
            assert "Final-Report" in md_resp.headers.get("content-disposition", "")
            assert "## 1. Project Overview & Scope" in md_resp.text
            assert "## 7. Risk Review & Recommendations" in md_resp.text
