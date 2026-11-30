"""Tests for weekly student upload progress brief, AI hook, and PDF export."""

from __future__ import annotations

import base64
import os
from datetime import UTC, datetime, timedelta
from io import BytesIO
from typing import Any
from uuid import uuid4

import pytest
from pypdf import PdfReader
from sqlalchemy import JSON, DefaultClause, MetaData, create_engine, event, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapper, Session
from sqlalchemy.pool import StaticPool

from app.db.base import Base
from app.db.models.core import (
    Course,
    CourseStaff,
    FunctionalModule,
    ProgressEvent,
    Project,
    ProjectGroup,
    Task,
    TaskAssignee,
    User,
)
from app.modules.a.models import GithubActivity, GithubRepoLink
from app.modules.b.weekly_progress_pdf import (
    WeeklyAISummaryDTO,
    set_weekly_ai_summarizer,
)
from app.modules.c.files_models import FileVersion, LogicalFile
from tests.b_fixtures import (
    _user,
    b_api,
    b_postgres_schema,
    b_test_database_url,
    build_b_world,
)


@pytest.fixture
def b_engine(monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    if os.getenv("B_TEST_DATABASE_URL"):
        with b_postgres_schema(b_test_database_url()) as engine:
            yield engine
        return
    engine = create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    )

    @event.listens_for(engine, "connect")
    def enforce_foreign_keys(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")
        connection.create_function("gen_random_uuid", 0, lambda: uuid4().hex)
        connection.create_function("to_regclass", 1, lambda _name: None)

    def ensure_tz(target, *_args):
        for key, val in list(vars(target).items()):
            if isinstance(val, datetime) and val.tzinfo is None:
                setattr(target, key, val.replace(tzinfo=UTC))

    event.listen(Mapper, "load", ensure_tz)
    event.listen(Mapper, "refresh", ensure_tz)

    metadata = MetaData()
    for table in Base.metadata.sorted_tables:
        portable = table.to_metadata(metadata)
        for column in portable.columns:
            if isinstance(column.type, JSONB):
                column.type = JSON()
            if (
                column.server_default is not None
                and str(column.server_default.arg) == "gen_random_uuid()"
            ):
                column.server_default = DefaultClause(text("(gen_random_uuid())"))
    metadata.create_all(engine)
    try:
        yield engine
    finally:
        event.remove(Mapper, "load", ensure_tz)
        event.remove(Mapper, "refresh", ensure_tz)
        engine.dispose()


@pytest.fixture
def setup_weekly(b_engine):
    now = datetime.now(UTC)
    old_ts = now - timedelta(days=12)
    recent_ts = now - timedelta(days=2)

    with Session(b_engine) as session:
        world = build_b_world(session, max_group_size=4)
        # Include XML special chars to verify safe PDF Paragraph escaping
        course = session.get(Course, world.course_id)
        assert course is not None
        course.name = "软件工程 <2026 & Spring>"
        group = session.get(ProjectGroup, world.group_id)
        assert group is not None
        group.name = "Alpha & <Beta> 组"
        project = session.get(Project, world.project_id)
        assert project is not None
        project.name = "智能教务 <Core>"

        leader = session.get(User, world.leader_id)
        assert leader is not None
        leader.name = "张三 <Leader>"

        ta = _user(session, tag=uuid4().hex[:8], role="ta", index=9, now=now)
        session.add(
            CourseStaff(course_id=world.course_id, user_id=ta.id, role="ta", permissions={})
        )

        mod = FunctionalModule(id=uuid4(), project_id=world.project_id, name="核心模块")
        session.add(mod)
        session.flush()

        # Task completed within 7 days (assigned to leader)
        t_recent_done = Task(
            id=uuid4(),
            project_id=world.project_id,
            module_id=mod.id,
            title="提交周报接口 & 测试",
            status="completed",
            progress_percent=100,
            completed_at=recent_ts,
        )
        # Task completed 12 days ago (must NOT count in weekly_completed_tasks)
        t_old_done = Task(
            id=uuid4(),
            project_id=world.project_id,
            module_id=mod.id,
            title="历史已完成任务",
            status="completed",
            progress_percent=100,
            completed_at=old_ts,
        )
        t_wip = Task(
            id=uuid4(),
            project_id=world.project_id,
            module_id=mod.id,
            title="进行中任务",
            status="in_progress",
            progress_percent=50,
        )
        session.add_all([t_recent_done, t_old_done, t_wip])
        session.flush()

        member1_id = world.member_ids[0]
        session.add_all(
            [
                TaskAssignee(task_id=t_recent_done.id, user_id=world.leader_id),
                TaskAssignee(task_id=t_old_done.id, user_id=member1_id),
                # Recent progress events: 1 by leader, 1 old by member1 (excluded)
                ProgressEvent(
                    id=uuid4(),
                    project_id=world.project_id,
                    task_id=t_recent_done.id,
                    actor_id=world.leader_id,
                    to_status="completed",
                    progress_after=100,
                    created_at=recent_ts,
                ),
                ProgressEvent(
                    id=uuid4(),
                    project_id=world.project_id,
                    task_id=t_old_done.id,
                    actor_id=member1_id,
                    to_status="completed",
                    progress_after=100,
                    created_at=old_ts,
                ),
            ]
        )

        # FileVersion: 1 recent by leader, 1 old by member1
        lf = LogicalFile(
            id=uuid4(),
            project_id=world.project_id,
            name="design-doc.pdf",
            name_key="design-doc.pdf",
            category="documents",
            latest_version_no=2,
            created_by=world.leader_id,
        )
        session.add(lf)
        session.flush()
        session.add_all(
            [
                FileVersion(
                    id=uuid4(),
                    file_id=lf.id,
                    version_no=1,
                    receipt_id=uuid4(),
                    storage_provider="local",
                    storage_object_id="obj-1",
                    storage_revision="rev-1",
                    content_hash="a" * 64,
                    original_name="design-v1.pdf",
                    extension="pdf",
                    mime_type="application/pdf",
                    size_bytes=1024,
                    uploaded_by=member1_id,
                    created_at=old_ts,
                ),
                FileVersion(
                    id=uuid4(),
                    file_id=lf.id,
                    version_no=2,
                    receipt_id=uuid4(),
                    storage_provider="local",
                    storage_object_id="obj-2",
                    storage_revision="rev-2",
                    content_hash="b" * 64,
                    original_name="design <v2>.pdf",
                    extension="pdf",
                    mime_type="application/pdf",
                    size_bytes=2048,
                    uploaded_by=world.leader_id,
                    created_at=recent_ts + timedelta(hours=2),
                ),
            ]
        )

        # GithubActivity: 1 recent by leader, 1 recent by member1, 1 old by member1
        link = GithubRepoLink(
            id=uuid4(),
            project_id=world.project_id,
            owner="org",
            repo="gp-weekly",
            installation_id=2002,
            default_branch="main",
        )
        session.add(link)
        session.flush()
        session.add_all(
            [
                GithubActivity(
                    id=uuid4(),
                    project_id=world.project_id,
                    link_id=link.id,
                    kind="commit",
                    external_id="sha-recent-1",
                    title="feat: weekly report pdf",
                    revision="sha-recent-1",
                    author_user_id=world.leader_id,
                    occurred_at=recent_ts + timedelta(hours=4),
                ),
                GithubActivity(
                    id=uuid4(),
                    project_id=world.project_id,
                    link_id=link.id,
                    kind="pull_request",
                    external_id="pr-recent-2",
                    title="fix: member pr",
                    revision="pr-recent-2",
                    author_user_id=member1_id,
                    occurred_at=recent_ts + timedelta(hours=1),
                ),
                GithubActivity(
                    id=uuid4(),
                    project_id=world.project_id,
                    link_id=link.id,
                    kind="commit",
                    external_id="sha-old-1",
                    title="chore: old commit",
                    revision="sha-old-1",
                    author_user_id=member1_id,
                    occurred_at=old_ts,
                ),
            ]
        )

        ta_id = ta.id
        session.commit()

    with b_api(b_engine) as api:
        yield api, world, ta_id


def test_weekly_brief_aggregation_and_permissions(setup_weekly):
    api, world, ta_id = setup_weekly
    cid = str(world.course_id)

    # Students cannot view teacher weekly brief
    stu_resp = api.as_user(world.leader_id).get(
        f"/api/v1/teacher/classes/{cid}/reports/weekly-brief"
    )
    assert stu_resp.status_code == 403

    # TA and teacher can read weekly brief
    ta_resp = api.as_user(ta_id).get(f"/api/v1/teacher/classes/{cid}/reports/weekly-brief")
    assert ta_resp.status_code == 200

    resp = api.as_user(world.teacher_id).get(f"/api/v1/teacher/classes/{cid}/reports/weekly-brief")
    assert resp.status_code == 200
    data = resp.json()["data"]

    assert data["total_students"] == 4
    assert data["active_students_this_week"] == 2
    assert data["total_weekly_uploads"] == 5  # leader(4) + member1(1)

    assert len(data["groups"]) == 1
    grp = data["groups"][0]
    assert grp["weekly_upload_count"] == 5
    assert grp["completed_tasks"] == 2  # overall snapshot: t_recent_done + t_old_done
    assert grp["total_tasks"] == 3

    by_uid = {s["user_id"]: s for s in data["students"]}
    leader_row = by_uid[str(world.leader_id)]
    assert leader_row["weekly_progress_events"] == 1
    assert leader_row["weekly_file_versions"] == 1
    assert leader_row["weekly_github_events"] == 1
    assert leader_row["weekly_completed_tasks"] == 1
    assert leader_row["total_weekly_uploads"] == 4
    assert leader_row["latest_upload_at"] is not None
    assert len(leader_row["recent_items"]) == 4

    member1_row = by_uid[str(world.member_ids[0])]
    assert member1_row["weekly_progress_events"] == 0
    assert member1_row["weekly_file_versions"] == 0
    assert member1_row["weekly_github_events"] == 1
    assert member1_row["weekly_completed_tasks"] == 0
    assert member1_row["total_weekly_uploads"] == 1

    ai = data["ai_summary"]
    assert ai["status"] == "pending_ai_integration"
    assert len(ai["highlights"]) >= 1
    assert len(ai["attention_needed"]) >= 1


def test_weekly_ai_summarizer_hook_swappable(setup_weekly):
    api, world, _ta_id = setup_weekly
    cid = str(world.course_id)

    class CustomSummarizer:
        def summarize(self, brief_payload: dict[str, Any]) -> WeeklyAISummaryDTO:
            course_name = brief_payload["course_name"]
            total_uploads = brief_payload["total_weekly_uploads"]
            return WeeklyAISummaryDTO(
                status="generated",
                provider="custom-llm",
                summary_text=f"AI 周报：{course_name} 本周共 {total_uploads} 次上传",
                highlights=["AI 亮点：核心小组推进稳定"],
                attention_needed=["AI 提醒：2 名同学本周零上传"],
            )

    set_weekly_ai_summarizer(CustomSummarizer())
    try:
        resp = api.as_user(world.teacher_id).get(
            f"/api/v1/teacher/classes/{cid}/reports/weekly-brief"
        )
        assert resp.status_code == 200
        ai = resp.json()["data"]["ai_summary"]
        assert ai["status"] == "generated"
        assert ai["provider"] == "custom-llm"
        assert "本周共 5 次上传" in ai["summary_text"]
        assert ai["highlights"] == ["AI 亮点：核心小组推进稳定"]
    finally:
        set_weekly_ai_summarizer(None)

    restored = api.as_user(world.teacher_id).get(
        f"/api/v1/teacher/classes/{cid}/reports/weekly-brief"
    )
    assert restored.status_code == 200
    assert restored.json()["data"]["ai_summary"]["status"] == "pending_ai_integration"


def test_pdf_export_and_download_plus_csv(setup_weekly):
    api, world, ta_id = setup_weekly
    cid = str(world.course_id)

    # TA without export_reports is forbidden
    denied = api.as_user(ta_id).post(
        f"/api/v1/teacher/classes/{cid}/reports/export",
        json={"format": "pdf"},
    )
    assert denied.status_code == 403

    # POST export format=pdf returns valid base64 PDF
    exp = api.as_user(world.teacher_id).post(
        f"/api/v1/teacher/classes/{cid}/reports/export",
        json={"format": "pdf"},
    )
    assert exp.status_code == 200
    exp_data = exp.json()["data"]
    assert exp_data["format"] == "pdf"
    assert exp_data["encoding"] == "base64"
    assert exp_data["mime_type"] == "application/pdf"
    assert exp_data["filename"].endswith("-weekly-progress-report.pdf")
    assert exp_data["download_href"].endswith("?format=pdf")

    decoded = base64.b64decode(exp_data["content"])
    assert decoded.startswith(b"%PDF-")
    reader = PdfReader(BytesIO(decoded))
    assert len(reader.pages) >= 1

    # GET download?format=pdf returns raw PDF bytes & preserves .pdf extension
    dl_pdf = api.as_user(world.teacher_id).get(
        f"/api/v1/teacher/classes/{cid}/reports/export/download?format=pdf"
    )
    assert dl_pdf.status_code == 200
    assert dl_pdf.headers["content-type"].startswith("application/pdf")
    assert 'filename="report.pdf"' in dl_pdf.headers["content-disposition"]
    assert dl_pdf.content.startswith(b"%PDF-")
    dl_reader = PdfReader(BytesIO(dl_pdf.content))
    assert len(dl_reader.pages) >= 1

    # CSV export & download still work cleanly
    exp_csv = api.as_user(world.teacher_id).post(
        f"/api/v1/teacher/classes/{cid}/reports/export",
        json={"format": "csv"},
    )
    assert exp_csv.status_code == 200
    assert exp_csv.json()["data"]["encoding"] == "utf-8"

    dl_csv = api.as_user(world.teacher_id).get(
        f"/api/v1/teacher/classes/{cid}/reports/export/download?format=csv"
    )
    assert dl_csv.status_code == 200
    assert 'filename="report.csv"' in dl_csv.headers["content-disposition"]
    assert dl_csv.content.startswith(b"\xef\xbb\xbf")
