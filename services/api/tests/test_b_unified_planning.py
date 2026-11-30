"""End-to-end tests for the unified Planning flow:
1. Import existing project/course files into setup materials (dedupe + extraction + access).
2. Flattened AI blueprint for both course and independent projects + re-run weight normalization.
3. Full manual milestone CRUD (POST/PATCH/DELETE + completed guard + leader check).
4. One-click task weight rebalance (proportional + all-zero + nested children + ai_code exclusion).
5. Unified single confirmation (solo immediate freeze, multi-member + 0-task exemption,
   leader force-freeze + late 补签, advisory baseline checklist, and C execution gate).
"""

from __future__ import annotations

import base64
import hashlib
import os
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import JSON, DefaultClause, MetaData, create_engine, event, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapper, Session
from sqlalchemy.pool import StaticPool

from app.api.auth import get_current_user
from app.api.errors import install_exception_handlers
from app.db.base import Base
from app.db.models import (
    BaselineVersion,
    Course,
    CourseMember,
    FunctionalModule,
    GroupMember,
    Milestone,
    PlanVersion,
    Project,
    ProjectGroup,
    ProjectMember,
    Requirement,
    Task,
    TaskMilestone,
    User,
)
from app.db.session import get_session
from app.modules.a import storage
from app.modules.a.models import AuditEvent
from app.modules.b import ai_blueprint_service, baseline_service, planning_service
from app.modules.b.models import (
    BBaselineScope,
    BCourseMaterialItem,
    BCourseMaterialVersion,
    BMilestoneDeliverable,
    BProjectMaterial,
    BTaskMeta,
    BTaskSuggestion,
)
from app.modules.b.planning_schemas import AdoptSuggestion, ForceFreezePlan
from app.modules.b.ports import get_verification_port
from app.modules.b.router import router as b_router
from app.modules.c.course_files_models import CourseFile, CourseFileVersion
from app.modules.c.execution_router import router as c_execution_router
from app.modules.c.files_models import FileVersion, LogicalFile
from app.modules.d import models as _d_models  # noqa: F401
from tests.b_fixtures import _user, b_postgres_schema, b_test_database_url


@pytest.fixture
def u_engine(monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("APP_MODE", "dev")
    monkeypatch.setenv("AI_PROVIDER", "fake")
    if os.getenv("B_TEST_DATABASE_URL"):
        with b_postgres_schema(b_test_database_url()) as pg_engine:
            yield pg_engine
        return

    engine = create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    )

    @event.listens_for(engine, "connect")
    def enforce_fk(conn, _):
        conn.execute("PRAGMA foreign_keys=ON")
        conn.create_function("gen_random_uuid", 0, lambda: uuid4().hex)

    @event.listens_for(Mapper, "before_insert")
    def fill_defaults(_, __, target):
        ts = datetime.now(UTC)
        for column in target.__table__.columns:
            if getattr(target, column.key, None) is not None:
                continue
            if column.primary_key and column.type.python_type is type(uuid4()):
                setattr(target, column.key, uuid4())
            elif column.key in {
                "created_at",
                "updated_at",
                "joined_at",
                "linked_at",
                "occurred_at",
                "checked_at",
                "decided_at",
                "synced_at",
                "recorded_at",
            }:
                setattr(target, column.key, ts)

    meta = MetaData()
    for table in Base.metadata.tables.values():
        clone = table.to_metadata(meta)
        for col in clone.columns:
            if isinstance(col.type, JSONB):
                col.type = JSON()
            if isinstance(col.server_default, DefaultClause):
                raw = str(col.server_default.arg)
                if "gen_random_uuid" in raw or "::jsonb" in raw or "now()" in raw:
                    col.server_default = None
    meta.create_all(engine)
    try:
        yield engine
    finally:
        event.remove(Mapper, "before_insert", fill_defaults)
        engine.dispose()


class ApiHarness:
    def __init__(self, engine):
        self.engine = engine
        self.current_user_id: UUID | None = None
        app = FastAPI()
        install_exception_handlers(app)

        @app.middleware("http")
        async def add_request_id(request, call_next):
            request.state.request_id = "unified-test"
            return await call_next(request)

        def override_session():
            with Session(engine) as session:
                yield session

        def override_user():
            assert self.current_user_id is not None
            with Session(engine) as s:
                user = s.get(User, self.current_user_id)
                assert user is not None
                s.expunge(user)
                return user

        app.dependency_overrides[get_session] = override_session
        app.dependency_overrides[get_current_user] = override_user
        app.include_router(b_router)
        app.include_router(c_execution_router, prefix="/api/v1")
        self.client = TestClient(app)

    def as_user(self, user_id: UUID):
        self.current_user_id = user_id
        return self

    def headers(self):
        return {"Idempotency-Key": f"k-{uuid4().hex}"}

    def get(self, path: str):
        return self.client.get(path)

    def post(self, path: str, body: dict | None = None, *, with_key: bool = True):
        hdrs = self.headers() if with_key else {}
        if body is None:
            return self.client.post(path, headers=hdrs)
        return self.client.post(path, json=body, headers=hdrs)

    def patch(self, path: str, body: dict, *, with_key: bool = False):
        hdrs = self.headers() if with_key else {}
        return self.client.patch(path, json=body, headers=hdrs)

    def put(self, path: str, body: dict):
        return self.client.put(path, json=body, headers=self.headers())

    def delete(self, path: str, *, with_key: bool = False):
        hdrs = self.headers() if with_key else {}
        return self.client.delete(path, headers=hdrs)


def _verified_student(session: Session, tag: str, index: int, name: str) -> User:
    now = datetime.now(UTC)
    user = _user(session, tag=tag, role="student", index=index, now=now)
    user.name = name
    session.flush()
    return user


def _seed_course_project(session: Session, *, member_count: int = 3):
    now = datetime.now(UTC)
    tag = uuid4().hex[:6]
    teacher = _user(session, tag=f"tch_{tag}", role="teacher", index=0, now=now)
    teacher.name = "张老师"
    members = [
        _verified_student(session, f"stu_{tag}", i + 1, f"成员{i + 1}") for i in range(member_count)
    ]
    outsider = _verified_student(session, f"out_{tag}", 99, "外人")
    course = Course(
        id=uuid4(),
        owner_id=teacher.id,
        code=f"CS{tag[:4].upper()}",
        name="软件工程实践",
        college="计算机学院",
        semester="2026-Fall",
        status="active",
        project_deadline=now + timedelta(days=60),
    )
    session.add(course)
    session.flush()
    for m in members:
        session.add(CourseMember(id=uuid4(), course_id=course.id, user_id=m.id, role="student"))
    group = ProjectGroup(
        id=uuid4(), course_id=course.id, leader_id=members[0].id, name=f"第{tag}组"
    )
    session.add(group)
    session.flush()
    for idx, m in enumerate(members):
        session.add(
            GroupMember(
                id=uuid4(),
                group_id=group.id,
                user_id=m.id,
                role="leader" if idx == 0 else "member",
            )
        )
    project = Project(
        id=uuid4(),
        course_id=course.id,
        group_id=group.id,
        name="统一规划演示项目",
        description="实现端到端项目协作与AI规划",
        lifecycle="active",
        setup_status="draft",
    )
    session.add(project)
    session.flush()
    for idx, m in enumerate(members):
        session.add(
            ProjectMember(
                id=uuid4(),
                project_id=project.id,
                user_id=m.id,
                role="leader" if idx == 0 else "member",
            )
        )
    session.commit()
    return {
        "teacher": teacher.id,
        "members": [m.id for m in members],
        "leader": members[0].id,
        "outsider": outsider.id,
        "course_id": course.id,
        "project_id": project.id,
    }


def _seed_independent_project(session: Session, *, member_count: int = 1):
    tag = uuid4().hex[:6]
    members = [
        _verified_student(session, f"ind_{tag}", i + 1, f"独立成员{i + 1}")
        for i in range(member_count)
    ]
    project = Project(
        id=uuid4(),
        course_id=None,
        group_id=None,
        name="独立开发项目",
        description=None,
        lifecycle="active",
        setup_status="draft",
    )
    session.add(project)
    session.flush()
    for idx, m in enumerate(members):
        session.add(
            ProjectMember(
                id=uuid4(),
                project_id=project.id,
                user_id=m.id,
                role="leader" if idx == 0 else "member",
            )
        )
    session.commit()
    return {
        "members": [m.id for m in members],
        "leader": members[0].id,
        "project_id": project.id,
    }


# ------------------------------------------------------------------ 1. File Import


def test_import_project_and_course_files_dedupe_extraction_and_access(u_engine):
    with Session(u_engine) as session:
        w = _seed_course_project(session, member_count=2)
        other = _seed_course_project(session, member_count=1)
        leader = session.get(User, w["leader"])
        assert leader is not None

        # 1) Project LogicalFile stored in pg_lob (.md)
        md_bytes = b"# Requirement Spec\n\nImplement unified planning flow."
        proj_receipt = storage.upload_direct(
            session,
            leader,
            scope="project",
            scope_id=w["project_id"],
            filename="spec.md",
            mime_type="text/markdown",
            data=md_bytes,
        )
        proj_lf = LogicalFile(
            id=uuid4(),
            project_id=w["project_id"],
            name="需求说明书.md",
            name_key="需求说明书.md",
            category="documents",
            latest_version_no=1,
            created_by=leader.id,
        )
        session.add(proj_lf)
        session.flush()
        session.add(
            FileVersion(
                id=uuid4(),
                file_id=proj_lf.id,
                version_no=1,
                receipt_id=proj_receipt.id,
                storage_provider=proj_receipt.provider,
                storage_object_id=proj_receipt.object_id,
                storage_revision=proj_receipt.revision or "v1",
                content_hash=proj_receipt.content_hash or "",
                original_name="spec.md",
                extension="md",
                mime_type="text/markdown",
                size_bytes=len(md_bytes),
                uploaded_by=leader.id,
            )
        )

        # 2) Project LogicalFile with unsupported image format (.png) -> failed, not 500
        png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
        png_receipt = storage.upload_direct(
            session,
            leader,
            scope="project",
            scope_id=w["project_id"],
            filename="arch.png",
            mime_type="image/png",
            data=png_bytes,
        )
        png_lf = LogicalFile(
            id=uuid4(),
            project_id=w["project_id"],
            name="架构图.png",
            name_key="架构图.png",
            category="images",
            latest_version_no=1,
            created_by=leader.id,
        )
        session.add(png_lf)
        session.flush()
        session.add(
            FileVersion(
                id=uuid4(),
                file_id=png_lf.id,
                version_no=1,
                receipt_id=png_receipt.id,
                storage_provider=png_receipt.provider,
                storage_object_id=png_receipt.object_id,
                storage_revision=png_receipt.revision or "v1",
                content_hash=png_receipt.content_hash or "",
                original_name="arch.png",
                extension="png",
                mime_type="image/png",
                size_bytes=len(png_bytes),
                uploaded_by=leader.id,
            )
        )

        # 3) CourseFile stored in pg_lob (.txt)
        course_txt = "课程实验指导：第1周完成需求基线，第2周完成核心开发。".encode()
        course_receipt = storage.upload_direct(
            session,
            leader,
            scope="course",
            scope_id=w["course_id"],
            filename="syllabus.txt",
            mime_type="text/plain",
            data=course_txt,
        )
        cf = CourseFile(
            id=uuid4(),
            course_id=w["course_id"],
            name="课程实验指导.txt",
            name_key="课程实验指导.txt",
            category="documents",
            latest_version_no=1,
            official_version_no=1,
            created_by=w["teacher"],
        )
        session.add(cf)
        session.flush()
        session.add(
            CourseFileVersion(
                id=uuid4(),
                file_id=cf.id,
                version_no=1,
                receipt_id=course_receipt.id,
                storage_provider=course_receipt.provider,
                storage_object_id=course_receipt.object_id,
                storage_revision=course_receipt.revision or "v1",
                content_hash=course_receipt.content_hash or "",
                original_name="syllabus.txt",
                extension="txt",
                mime_type="text/plain",
                size_bytes=len(course_txt),
                uploaded_by=w["teacher"],
            )
        )

        # 4) Published BCourseMaterialItem with base64 content
        cm_bytes = "课程评分标准：代码质量与团队协作各占50%。".encode()
        cm = BCourseMaterialItem(
            id=uuid4(),
            course_id=w["course_id"],
            name="评分标准.md",
            visibility="all",
            status="published",
            latest_version_no=1,
            mime_type="text/markdown",
            size_bytes=len(cm_bytes),
            uploaded_by=w["teacher"],
        )
        session.add(cm)
        session.flush()
        session.add(
            BCourseMaterialVersion(
                id=uuid4(),
                material_id=cm.id,
                version_no=1,
                original_name="rubric.md",
                mime_type="text/markdown",
                size_bytes=len(cm_bytes),
                checksum=hashlib.sha256(cm_bytes).hexdigest(),
                content_base64=base64.b64encode(cm_bytes).decode("ascii"),
                uploaded_by=w["teacher"],
            )
        )

        # 5) CourseFile whose remote storage is unavailable -> unavailable, not 500
        unavail_cf = CourseFile(
            id=uuid4(),
            course_id=w["course_id"],
            name="远程讲义.pdf",
            name_key="远程讲义.pdf",
            category="documents",
            latest_version_no=1,
            created_by=w["teacher"],
        )
        session.add(unavail_cf)
        session.flush()
        session.add(
            CourseFileVersion(
                id=uuid4(),
                file_id=unavail_cf.id,
                version_no=1,
                receipt_id=uuid4(),
                storage_provider="supabase",
                storage_object_id="course/missing/lecture.pdf",
                storage_revision="rev1",
                content_hash=hashlib.sha256(b"missing").hexdigest(),
                original_name="lecture.pdf",
                extension="pdf",
                mime_type="application/pdf",
                size_bytes=1024,
                uploaded_by=w["teacher"],
            )
        )

        # 6) Foreign project file (should NOT be importable)
        foreign_lf = LogicalFile(
            id=uuid4(),
            project_id=other["project_id"],
            name="他人机密.md",
            name_key="他人机密.md",
            category="documents",
            latest_version_no=1,
            created_by=other["leader"],
        )
        session.add(foreign_lf)
        session.flush()
        session.add(
            FileVersion(
                id=uuid4(),
                file_id=foreign_lf.id,
                version_no=1,
                receipt_id=uuid4(),
                storage_provider="supabase",
                storage_object_id="other/secret.md",
                storage_revision="rev1",
                content_hash=hashlib.sha256(b"secret").hexdigest(),
                original_name="secret.md",
                extension="md",
                mime_type="text/markdown",
                size_bytes=12,
                uploaded_by=other["leader"],
            )
        )
        session.commit()
        proj_lf_id = proj_lf.id
        png_lf_id = png_lf.id
        cf_id = cf.id
        cm_id = cm.id
        unavail_cf_id = unavail_cf.id
        foreign_lf_id = foreign_lf.id

    api = ApiHarness(u_engine)

    # Outsider cannot import
    api.as_user(w["outsider"])
    denied = api.post(
        f"/api/v1/projects/{w['project_id']}/materials/import-files",
        {"file_ids": [str(proj_lf_id)]},
        with_key=False,
    )
    assert denied.status_code in (403, 404)

    # Active member imports all files (including duplicate in same batch + foreign file)
    api.as_user(w["members"][1])
    resp = api.post(
        f"/api/v1/projects/{w['project_id']}/materials/import-files",
        {
            "file_ids": [
                str(proj_lf_id),
                str(png_lf_id),
                str(cf_id),
                str(cm_id),
                str(unavail_cf_id),
                str(proj_lf_id),  # duplicate within same request
                str(foreign_lf_id),  # foreign project file
            ]
        },
        with_key=False,
    )
    assert resp.status_code == 201, resp.text
    data = resp.json()["data"]
    by_title = {item["title"]: item for item in data["imported"]}
    assert len(data["imported"]) == 5
    assert by_title["需求说明书.md"]["extract_status"] == "ready"
    assert "Implement unified planning flow." in (by_title["需求说明书.md"]["text"] or "")
    assert by_title["课程实验指导.txt"]["extract_status"] == "ready"
    assert "课程实验指导" in (by_title["课程实验指导.txt"]["text"] or "")
    assert by_title["评分标准.md"]["extract_status"] == "ready"
    assert by_title["架构图.png"]["extract_status"] == "failed"
    assert by_title["架构图.png"]["extract_reason"]
    assert by_title["远程讲义.pdf"]["extract_status"] == "unavailable"

    skipped_map = {(s["file_id"], s["reason"]) for s in data["skipped"]}
    assert (str(proj_lf_id), "already_imported") in skipped_map
    assert (str(foreign_lf_id), "not_found") in skipped_map

    # Re-importing on a second request deduplicates cleanly
    resp2 = api.post(
        f"/api/v1/projects/{w['project_id']}/materials/import-files",
        {"file_ids": [str(proj_lf_id), str(cf_id), str(cm_id)]},
        with_key=False,
    )
    assert resp2.status_code == 201, resp2.text
    data2 = resp2.json()["data"]
    assert data2["imported"] == []
    assert {(s["file_id"], s["reason"]) for s in data2["skipped"]} == {
        (str(proj_lf_id), "already_imported"),
        (str(cf_id), "already_imported"),
        (str(cm_id), "already_imported"),
    }


# ------------------------------------------------------------------ 2. Flattened AI Blueprint


def test_ai_blueprint_course_and_independent_direct_draft_and_rerun_weight_100(u_engine):
    with Session(u_engine) as session:
        w = _seed_course_project(session, member_count=2)
        leader = session.get(User, w["leader"])
        member = session.get(User, w["members"][1])
        assert leader is not None and member is not None

        mat = BProjectMaterial(
            id=uuid4(),
            project_id=w["project_id"],
            kind="text",
            title="课程分工计划.md",
            text_content="模块A由成员1负责，模块B由成员2负责，第1周完成原型。",
            extract_status="ready",
            created_by=leader.id,
        )
        session.add(mat)
        session.commit()

        class FirstRunProvider:
            name = "test-llm"
            is_placeholder = False
            model = "test-model"
            last_usage = None

            def generate(self, feature, payload, *, timeout):
                return {
                    "modules": [
                        {"name": "核心后端", "description": "接口与数据库"},
                        {"name": "前端交互", "description": "工作台页面"},
                    ],
                    "requirements": [
                        {
                            "title": "后端 API 接口实现",
                            "description": "完成核心 CRUD",
                            "module": "核心后端",
                            "priority": "high",
                            "material_id": str(mat.id),
                            "quote": "模块A由成员1负责",
                        }
                    ],
                    "milestones": [
                        {
                            "title": "M1 原型评审",
                            "description": "核心可运行",
                            "deadline": "2026-12-10",
                            "deliverables": ["接口文档"],
                        }
                    ],
                    "tasks": [
                        {
                            "title": "实现后端核心接口",
                            "description": "FastAPI 路由与服务",
                            "module": "核心后端",
                            "requirement_titles": ["后端 API 接口实现"],
                            "milestone_titles": ["M1 原型评审"],
                            "assignee_ids": [str(leader.id)],
                            "priority": "high",
                            "weight": 60,
                            "acceptance_criteria": ["接口测试全部通过"],
                        },
                        {
                            "title": "实现前端工作台",
                            "description": "Next.js 页面",
                            "module": "前端交互",
                            "requirement_titles": [],
                            "milestone_titles": ["M1 原型评审"],
                            "assignee_ids": [str(member.id)],
                            "priority": "medium",
                            "weight": 40,
                            "acceptance_criteria": ["页面交互正常"],
                        },
                    ],
                    "in_scope": "",
                    "out_of_scope": "",
                }

        res1 = ai_blueprint_service.generate_and_apply_blueprint(
            session, leader, w["project_id"], get_verification_port(), provider=FirstRunProvider()
        )
        session.commit()

        # Course project MUST write directly into draft plan tasks (NOT b_task_suggestions!)
        assert res1.tasks_added == 2
        assert res1.suggestions_added == 0
        assert (
            session.scalars(
                select(BTaskSuggestion).where(BTaskSuggestion.project_id == w["project_id"])
            ).all()
            == []
        )
        tasks_after_1 = list(
            session.scalars(select(Task).where(Task.project_id == w["project_id"]))
        )
        assert len(tasks_after_1) == 2
        assert sum(int(t.weight) for t in tasks_after_1) == 100
        assert set(
            session.scalars(select(BTaskMeta.origin).where(BTaskMeta.project_id == w["project_id"]))
        ) == {"ai"}

        # Auto-filled scope and auto-assigned module owners
        scope = session.get(BBaselineScope, w["project_id"])
        assert scope is not None and scope.in_scope.strip() != ""
        mods = {
            m.name: m
            for m in session.scalars(
                select(FunctionalModule).where(FunctionalModule.project_id == w["project_id"])
            )
        }
        assert mods["核心后端"].owner_id == leader.id
        assert mods["前端交互"].owner_id == member.id

        # Second run adds 2 more tasks -> total weight MUST re-normalize strictly to 100!
        class SecondRunProvider:
            name = "test-llm"
            is_placeholder = False
            model = "test-model"
            last_usage = None

            def generate(self, feature, payload, *, timeout):
                return {
                    "modules": [{"name": "测试与部署", "description": "CI/CD"}],
                    "requirements": [],
                    "milestones": [],
                    "tasks": [
                        {
                            "title": "编写集成测试",
                            "description": "覆盖所有关键路径",
                            "module": "测试与部署",
                            "requirement_titles": [],
                            "milestone_titles": [],
                            "assignee_ids": [str(member.id)],
                            "priority": "medium",
                            "weight": 50,
                            "acceptance_criteria": ["pytest 绿灯"],
                        },
                        {
                            "title": "配置生产部署",
                            "description": "Docker 构建",
                            "module": "测试与部署",
                            "requirement_titles": [],
                            "milestone_titles": [],
                            "assignee_ids": [str(leader.id)],
                            "priority": "low",
                            "weight": 50,
                            "acceptance_criteria": ["容器健康检查通过"],
                        },
                    ],
                    "in_scope": "",
                    "out_of_scope": "",
                }

        res2 = ai_blueprint_service.generate_and_apply_blueprint(
            session, leader, w["project_id"], get_verification_port(), provider=SecondRunProvider()
        )
        session.commit()
        assert res2.tasks_added == 2
        assert res2.suggestions_added == 0
        tasks_after_2 = list(
            session.scalars(select(Task).where(Task.project_id == w["project_id"]))
        )
        assert len(tasks_after_2) == 4
        assert sum(int(t.weight) for t in tasks_after_2) == 100

        # Course project can view & edit draft plan BEFORE baseline freeze
        plan_dto = planning_service.plan_view(session, leader, w["project_id"])
        assert plan_dto.can_edit is True
        assert plan_dto.root_weight_total == 100

        # Verify adopt_suggestion preserves assignee_ids, milestone titles, and priority
        req = session.scalar(select(Requirement).where(Requirement.project_id == w["project_id"]))
        assert req is not None
        sugg = BTaskSuggestion(
            id=uuid4(),
            project_id=w["project_id"],
            requirement_id=req.id,
            fingerprint=f"fp-{uuid4().hex}",
            title="采纳测试任务",
            description="保留负责人与里程碑",
            acceptance_criteria=["可正常验收"],
            suggested_assignee_ids_json=[str(member.id)],
            suggested_weight=15,
            proposed_payload_json={"milestone_titles": ["M1 原型评审"], "priority": "high"},
            provider="fake",
            is_placeholder=True,
            created_by=leader.id,
        )
        session.add(sugg)
        session.flush()
        adopted = planning_service.adopt_suggestion(
            session, leader, w["project_id"], sugg.id, AdoptSuggestion(), get_verification_port()
        )
        assert [a.id for a in adopted.assignees] == [member.id]
        assert len(adopted.milestone_ids) == 1
        assert adopted.priority == "high"
        assert adopted.weight == 15

    # Also verify HTTP POST /ai/generate-plan on an independent project with fake provider
    with Session(u_engine) as session:
        ind = _seed_independent_project(session, member_count=1)
        session.add(
            BProjectMaterial(
                id=uuid4(),
                project_id=ind["project_id"],
                kind="text",
                title="独立项目方案.md",
                text_content="搭建任务看板和AI辅助验收流程。",
                extract_status="ready",
                created_by=ind["leader"],
            )
        )
        session.commit()

    api = ApiHarness(u_engine).as_user(ind["leader"])
    http_bp = api.post(f"/api/v1/projects/{ind['project_id']}/ai/generate-plan", {})
    assert http_bp.status_code == 200, http_bp.text
    bp_data = http_bp.json()["data"]
    assert bp_data["tasks_added"] >= 1
    assert bp_data["suggestions_added"] == 0
    assert bp_data["needs_human_review"] is True
    plan_ind = api.get(f"/api/v1/projects/{ind['project_id']}/plan").json()["data"]
    assert plan_ind["root_weight_total"] == 100


# ------------------------------------------------------------------ 3. Manual Milestone CRUD


def test_manual_milestone_crud_and_completed_guard(u_engine):
    with Session(u_engine) as session:
        w = _seed_course_project(session, member_count=2)
        mod = FunctionalModule(
            id=uuid4(), project_id=w["project_id"], owner_id=w["leader"], name="默认模块"
        )
        session.add(mod)
        session.flush()
        task = Task(
            id=uuid4(),
            project_id=w["project_id"],
            module_id=mod.id,
            title="关联任务",
            weight=100,
            created_by=w["leader"],
        )
        session.add(task)
        session.commit()
        task_id = task.id

    api = ApiHarness(u_engine)
    # Regular member can create milestone with date string and deliverables
    api.as_user(w["members"][1])
    created = api.post(
        f"/api/v1/projects/{w['project_id']}/milestones",
        {
            "title": "阶段一：MVP",
            "description": "完成最小可用版本",
            "deadline": "2026-12-20",
            "deliverables": ["需求文档", "演示视频"],
        },
        with_key=False,
    )
    assert created.status_code == 201, created.text
    ms = created.json()["data"]
    ms_id = ms["id"]
    assert ms["title"] == "阶段一：MVP"
    assert ms["deliverables_total"] == 2, ms
    assert [d["title"] for d in ms["deliverables"]] == ["需求文档", "演示视频"]

    # Member can PATCH milestone title/description/deadline + audit event recorded
    patched = api.patch(
        f"/api/v1/projects/{w['project_id']}/milestones/{ms_id}",
        {
            "title": "阶段一：MVP 升级版",
            "description": "增加联调演示",
            "deadline": "2026-12-25T23:59:00Z",
            "reason": "配合课程答辩调整",
        },
    )
    assert patched.status_code == 200, patched.text
    ms2 = patched.json()["data"]
    assert ms2["title"] == "阶段一：MVP 升级版"
    assert len(ms2["date_changes"]) == 1
    assert ms2["date_changes"][0]["reason"] == "配合课程答辩调整"

    # Link a task to this milestone
    with Session(u_engine) as session:
        session.add(TaskMilestone(task_id=task_id, milestone_id=UUID(ms_id)))
        session.commit()

    # Regular member CANNOT delete milestone (leader only)
    forbidden_del = api.delete(f"/api/v1/projects/{w['project_id']}/milestones/{ms_id}")
    assert forbidden_del.status_code == 403
    assert forbidden_del.json()["error"]["code"] == "PROJECT_LEADER_REQUIRED"

    # Completed milestone CANNOT be deleted (409 MILESTONE_COMPLETED)
    with Session(u_engine) as session:
        row = session.get(Milestone, UUID(ms_id))
        assert row is not None
        row.status = "completed"
        session.commit()

    api.as_user(w["leader"])
    completed_del = api.delete(f"/api/v1/projects/{w['project_id']}/milestones/{ms_id}")
    assert completed_del.status_code == 409
    assert completed_del.json()["error"]["code"] == "MILESTONE_COMPLETED"

    # Reopen and delete as leader -> cleanly removes links, deliverables, milestone
    with Session(u_engine) as session:
        row = session.get(Milestone, UUID(ms_id))
        assert row is not None
        row.status = "not_started"
        session.commit()

    deleted = api.delete(f"/api/v1/projects/{w['project_id']}/milestones/{ms_id}")
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["data"] == {"deleted": True, "id": ms_id}

    with Session(u_engine) as session:
        assert session.get(Milestone, UUID(ms_id)) is None
        assert (
            session.scalars(
                select(TaskMilestone).where(TaskMilestone.milestone_id == UUID(ms_id))
            ).all()
            == []
        )
        assert (
            session.scalars(
                select(BMilestoneDeliverable).where(
                    BMilestoneDeliverable.milestone_id == UUID(ms_id)
                )
            ).all()
            == []
        )
        actions = list(
            session.scalars(
                select(AuditEvent.action).where(AuditEvent.project_id == w["project_id"])
            )
        )
        assert "project.milestone.created" in actions
        assert "project.milestone.updated" in actions
        assert "project.milestone.deleted" in actions


# ------------------------------------------------------------------ 4. Weight Rebalance


def test_plan_rebalance_weights_proportional_zero_and_nested_children(u_engine):
    # Pure largest-remainder helper checks
    assert planning_service._distribute_weights([0, 0, 0], 100) == [34, 33, 33]
    assert sum(planning_service._distribute_weights([1000, 1, 1, 1], 100)) == 100
    assert all(w >= 1 for w in planning_service._distribute_weights([1000, 1, 1, 1], 100))
    assert planning_service._distribute_weights([1] * 100, 100) == [1] * 100

    with Session(u_engine) as session:
        w = _seed_course_project(session, member_count=2)
        mod = FunctionalModule(
            id=uuid4(), project_id=w["project_id"], owner_id=w["leader"], name="后端"
        )
        session.add(mod)
        session.commit()
        mod_id = mod.id

    api = ApiHarness(u_engine).as_user(w["leader"])

    def add_task(title: str, weight: int, parent: str | None = None):
        r = api.post(
            f"/api/v1/projects/{w['project_id']}/plan/tasks",
            {
                "title": title,
                "module_id": str(mod_id),
                "parent_task_id": parent,
                "assignee_ids": [str(w["leader"])],
                "weight": weight,
                "criteria": [{"text": f"{title} 验收通过"}],
            },
        )
        assert r.status_code == 201, r.text
        return r.json()["data"]

    r1 = add_task("顶层1", 50)
    r2 = add_task("顶层2", 30)
    r3 = add_task("顶层3", 40)
    c1 = add_task("子任务1", 10, parent=r1["id"])
    c2 = add_task("子任务2", 20, parent=r1["id"])

    # Add an ai_code root task that MUST be excluded from planned root normalization
    with Session(u_engine) as session:
        code_task = Task(
            id=uuid4(),
            project_id=w["project_id"],
            module_id=mod_id,
            title="代码发现补充任务",
            weight=10,
            created_by=w["leader"],
        )
        session.add(code_task)
        session.flush()
        session.add(
            BTaskMeta(
                task_id=code_task.id,
                project_id=w["project_id"],
                seq=99,
                content_version=1,
                origin="ai_code",
            )
        )
        session.commit()
        code_task_id = str(code_task.id)

    rebalanced = api.post(
        f"/api/v1/projects/{w['project_id']}/plan/rebalance-weights", with_key=False
    )
    assert rebalanced.status_code == 200, rebalanced.text
    plan_data = rebalanced.json()["data"]
    assert plan_data["root_weight_total"] == 100
    tasks_by_id = {t["id"]: t for t in plan_data["tasks"]}
    assert tasks_by_id[code_task_id]["weight"] == 10  # ai_code untouched
    planned_sum = (
        tasks_by_id[r1["id"]]["weight"]
        + tasks_by_id[r2["id"]]["weight"]
        + tasks_by_id[r3["id"]]["weight"]
    )
    assert planned_sum == 100
    assert (
        tasks_by_id[c1["id"]]["weight"] + tasks_by_id[c2["id"]]["weight"]
        == tasks_by_id[r1["id"]]["weight"]
    )


# ------------------------------------------------------------------ 5. Unified Confirmation Flows


def test_unified_confirmation_solo_immediate_freeze_and_tasks_only(u_engine):
    with Session(u_engine) as session:
        w = _seed_independent_project(session, member_count=2)
        # Ownerless module, empty scope, 0 requirements, unbalanced root weights
        mod = FunctionalModule(id=uuid4(), project_id=w["project_id"], owner_id=None, name="核心")
        session.add(mod)
        session.commit()
        mod_id = mod.id

    api = ApiHarness(u_engine).as_user(w["leader"])
    for title in ("任务一", "任务二"):
        r = api.post(
            f"/api/v1/projects/{w['project_id']}/plan/tasks",
            {
                "title": title,
                "module_id": str(mod_id),
                "assignee_ids": [str(w["leader"])],  # member[1] has 0 tasks -> exempt!
                "weight": 60,
                "criteria": [{"text": "测试通过"}],
            },
        )
        assert r.status_code == 201, r.text

    # Before submit: status is draft with root_weight_total issue (120 != 100)
    st0 = api.get(f"/api/v1/projects/{w['project_id']}/planning/unified-status").json()["data"]
    assert st0["state"] == "draft"
    assert st0["counts"]["root_weight_sum"] == 120
    assert any(i["code"] == "root_weight_total" for i in st0["issues"])

    # Submit with auto_rebalance=True -> auto-fills scope/owner, rebalances to 100, freezes BOTH!
    submitted = api.post(
        f"/api/v1/projects/{w['project_id']}/planning/submit",
        {"auto_rebalance": True},
        with_key=False,
    )
    assert submitted.status_code == 200, submitted.text
    st = submitted.json()["data"]
    assert st["state"] == "frozen"
    assert st["baseline_status"] == "frozen"
    assert st["plan_status"] == "frozen"
    assert st["counts"]["root_weight_sum"] == 100
    assert st["can_start_execution"] is True
    assert st["force_frozen"] is False

    conf_by_uid = {c["user_id"]: c for c in st["confirmations"]}
    assert conf_by_uid[str(w["leader"])]["status"] == "confirmed"
    assert conf_by_uid[str(w["leader"])]["required"] is True
    assert conf_by_uid[str(w["members"][1])]["status"] == "exempt"
    assert conf_by_uid[str(w["members"][1])]["required"] is False

    with Session(u_engine) as session:
        scope = session.get(BBaselineScope, w["project_id"])
        assert scope is not None and scope.in_scope.strip() != ""
        mod_row = session.get(FunctionalModule, mod_id)
        assert mod_row is not None and mod_row.owner_id == w["leader"]
        bv = session.scalar(
            select(BaselineVersion).where(BaselineVersion.project_id == w["project_id"])
        )
        pv = session.scalar(select(PlanVersion).where(PlanVersion.project_id == w["project_id"]))
        assert bv is not None and bv.status == "frozen"
        assert pv is not None and pv.status == "frozen"


def test_unified_confirmation_multi_member_0task_exemption_and_c_execution_gate(u_engine):
    with Session(u_engine) as session:
        w = _seed_course_project(session, member_count=3)
        leader, mem_a, mem_b = w["members"]
        mod = FunctionalModule(
            id=uuid4(), project_id=w["project_id"], owner_id=leader, name="业务模块"
        )
        session.add(mod)
        session.flush()
        req = Requirement(
            id=uuid4(),
            project_id=w["project_id"],
            module_id=mod.id,
            title="核心业务需求",
            status="draft",
            created_by=leader,
        )
        session.add(req)
        session.add(
            BBaselineScope(project_id=w["project_id"], in_scope="覆盖核心业务", updated_by=leader)
        )
        session.commit()
        mod_id, req_id = mod.id, req.id

        # Advisory manual checklist: ready=True even without ticking manual checkboxes!
        leader_user = session.get(User, leader)
        assert leader_user is not None
        ck = baseline_service.checklist(session, leader_user, w["project_id"])
        assert ck.ready is True

    api = ApiHarness(u_engine).as_user(leader)
    t_leader = api.post(
        f"/api/v1/projects/{w['project_id']}/plan/tasks",
        {
            "title": "组长任务",
            "module_id": str(mod_id),
            "requirement_ids": [str(req_id)],
            "assignee_ids": [str(leader)],
            "weight": 50,
            "criteria": [{"text": "验收标准1"}],
        },
    ).json()["data"]
    t_mem_a = api.post(
        f"/api/v1/projects/{w['project_id']}/plan/tasks",
        {
            "title": "成员A任务",
            "module_id": str(mod_id),
            "requirement_ids": [str(req_id)],
            "assignee_ids": [str(mem_a)],
            "weight": 50,
            "criteria": [{"text": "验收标准2"}],
        },
    ).json()["data"]
    # mem_b has 0 tasks -> exempt!

    # Leader submits -> pending_confirmation (waiting only for mem_a)
    sub = api.post(f"/api/v1/projects/{w['project_id']}/planning/submit", {}, with_key=False)
    assert sub.status_code == 200, sub.text
    st = sub.json()["data"]
    assert st["state"] == "pending_confirmation"
    assert st["can_start_execution"] is True  # leader already confirmed!
    conf_map = {c["user_id"]: c for c in st["confirmations"]}
    assert conf_map[str(leader)]["status"] == "confirmed"
    assert conf_map[str(mem_a)]["status"] == "pending"
    assert conf_map[str(mem_b)]["status"] == "exempt"

    # C execution gate during pending_confirmation:
    # 1) Confirmed leader CAN start their own task immediately!
    with Session(u_engine) as session:
        leader_task_ver = session.get(Task, UUID(t_leader["id"])).lock_version
    start_leader = api.post(
        f"/api/v1/tasks/{t_leader['id']}/start",
        {"expected_version": leader_task_ver},
        with_key=False,
    )
    assert start_leader.status_code == 200, start_leader.text
    assert start_leader.json()["data"]["status"] == "in_progress"

    # 2) Unconfirmed mem_a is still BLOCKED until they confirm!
    api.as_user(mem_a)
    st_a = api.get(f"/api/v1/projects/{w['project_id']}/planning/unified-status").json()["data"]
    assert st_a["can_confirm"] is True
    assert st_a["can_start_execution"] is False
    with Session(u_engine) as session:
        mem_a_task_ver = session.get(Task, UUID(t_mem_a["id"])).lock_version
    start_a_blocked = api.post(
        f"/api/v1/tasks/{t_mem_a['id']}/start",
        {"expected_version": mem_a_task_ver},
        with_key=False,
    )
    assert start_a_blocked.status_code == 409
    assert start_a_blocked.json()["error"]["code"] == "PROJECT_NOT_READY"

    # 3) mem_a confirms -> mem_b is 0-task exempt so BOTH baseline and plan freeze atomically!
    confirmed = api.post(f"/api/v1/projects/{w['project_id']}/planning/confirm", with_key=False)
    assert confirmed.status_code == 200, confirmed.text
    st_frozen = confirmed.json()["data"]
    assert st_frozen["state"] == "frozen"
    assert st_frozen["baseline_status"] == "frozen"
    assert st_frozen["plan_status"] == "frozen"
    assert st_frozen["can_start_execution"] is True

    with Session(u_engine) as session:
        assert session.get(Requirement, req_id).status == "confirmed"

    # 4) mem_a can now start their task cleanly!
    start_a_ok = api.post(
        f"/api/v1/tasks/{t_mem_a['id']}/start",
        {"expected_version": mem_a_task_ver},
        with_key=False,
    )
    assert start_a_ok.status_code == 200, start_a_ok.text
    assert start_a_ok.json()["data"]["status"] == "in_progress"


def test_unified_force_freeze_late_signoff_and_plan_force_freeze(u_engine):
    with Session(u_engine) as session:
        w = _seed_course_project(session, member_count=3)
        leader, mem_a, mem_b = w["members"]
        mod = FunctionalModule(id=uuid4(), project_id=w["project_id"], owner_id=leader, name="系统")
        session.add(mod)
        session.commit()
        mod_id = mod.id

    api = ApiHarness(u_engine).as_user(leader)
    for uid, weight, title in ((leader, 40, "任务L"), (mem_a, 30, "任务A"), (mem_b, 30, "任务B")):
        r = api.post(
            f"/api/v1/projects/{w['project_id']}/plan/tasks",
            {
                "title": title,
                "module_id": str(mod_id),
                "assignee_ids": [str(uid)],
                "weight": weight,
                "criteria": [{"text": "通过验证"}],
            },
        )
        assert r.status_code == 201, r.text

    # Submit -> pending_confirmation
    sub = api.post(f"/api/v1/projects/{w['project_id']}/planning/submit", {}, with_key=False)
    assert sub.status_code == 200
    assert sub.json()["data"]["state"] == "pending_confirmation"

    # Short reason rejected
    bad_ff = api.post(
        f"/api/v1/projects/{w['project_id']}/planning/force-freeze",
        {"reason": "x"},
        with_key=False,
    )
    assert bad_ff.status_code == 422

    # Non-leader rejected
    api.as_user(mem_a)
    non_leader_ff = api.post(
        f"/api/v1/projects/{w['project_id']}/planning/force-freeze",
        {"reason": "非组长尝试"},
        with_key=False,
    )
    assert non_leader_ff.status_code == 403

    # Leader force-freezes -> frozen, unconfirmed members visibly pending for late 补签
    api.as_user(leader)
    ff = api.post(
        f"/api/v1/projects/{w['project_id']}/planning/force-freeze",
        {"reason": "答辩截止前锁定方案"},
        with_key=False,
    )
    assert ff.status_code == 200, ff.text
    st_ff = ff.json()["data"]
    assert st_ff["state"] == "frozen"
    assert st_ff["baseline_status"] == "frozen"
    assert st_ff["plan_status"] == "frozen"
    assert st_ff["force_frozen"] is True
    assert st_ff["force_freeze_reason"] == "答辩截止前锁定方案"

    conf_ff = {c["user_id"]: c for c in st_ff["confirmations"]}
    assert conf_ff[str(leader)]["status"] == "confirmed"
    assert conf_ff[str(mem_a)]["status"] == "pending"
    assert conf_ff[str(mem_b)]["status"] == "pending"

    # mem_a sees can_confirm=True and performs late 补签!
    api.as_user(mem_a)
    st_a_before = api.get(f"/api/v1/projects/{w['project_id']}/planning/unified-status").json()[
        "data"
    ]
    assert st_a_before["can_confirm"] is True
    late = api.post(f"/api/v1/projects/{w['project_id']}/planning/confirm", with_key=False)
    assert late.status_code == 200, late.text
    st_after = late.json()["data"]
    conf_after = {c["user_id"]: c for c in st_after["confirmations"]}
    assert conf_after[str(mem_a)]["status"] == "confirmed"
    assert conf_after[str(mem_a)]["confirmed_at"] is not None
    assert conf_after[str(mem_b)]["status"] == "pending"
    assert st_after["can_confirm"] is False

    # Also test standalone POST /plan/force-freeze + C execution unblocked by frozen plan alone
    with Session(u_engine) as session:
        w2 = _seed_independent_project(session, member_count=2)
        mod2 = FunctionalModule(
            id=uuid4(), project_id=w2["project_id"], owner_id=w2["leader"], name="独立模块"
        )
        session.add(mod2)
        session.commit()
        mod2_id = mod2.id

    api.as_user(w2["leader"])
    t2 = api.post(
        f"/api/v1/projects/{w2['project_id']}/plan/tasks",
        {
            "title": "独立强制冻结任务",
            "module_id": str(mod2_id),
            "assignee_ids": [str(w2["leader"])],
            "weight": 100,
            "criteria": [{"text": "可运行"}],
        },
    ).json()["data"]

    ff_plan = api.post(
        f"/api/v1/projects/{w2['project_id']}/plan/force-freeze",
        ForceFreezePlan(reason="单人先冻结开始开发").model_dump(),
        with_key=False,
    )
    assert ff_plan.status_code == 200, ff_plan.text
    assert ff_plan.json()["data"]["status"] == "frozen"

    # Even though setup_status is still "draft", frozen plan_version unblocks C execution!
    with Session(u_engine) as session:
        t2_ver = session.get(Task, UUID(t2["id"])).lock_version
    start_t2 = api.post(
        f"/api/v1/tasks/{t2['id']}/start",
        {"expected_version": t2_ver},
        with_key=False,
    )
    assert start_t2.status_code == 200, start_t2.text
    assert start_t2.json()["data"]["status"] == "in_progress"


# ------------------------------------------------------------------ 6. Zero-Milestone Optional Flow


def test_zero_milestone_full_lifecycle_and_include_milestones_toggle(u_engine):
    with Session(u_engine) as session:
        w = _seed_course_project(session, member_count=2)
        leader, member = w["members"]
        session.add(
            BProjectMaterial(
                id=uuid4(),
                project_id=w["project_id"],
                kind="text",
                title="无里程碑方案.md",
                text_content="成员1负责接口开发，成员2负责前端页面，无需划分阶段里程碑。",
                extract_status="ready",
                created_by=leader,
            )
        )
        session.commit()

    api = ApiHarness(u_engine).as_user(leader)

    # 1) POST /ai/generate-plan with include_milestones=False skips milestones & task_milestones
    gen = api.post(
        f"/api/v1/projects/{w['project_id']}/ai/generate-plan",
        {"include_milestones": False},
    )
    assert gen.status_code == 200, gen.text
    gen_data = gen.json()["data"]
    assert gen_data["milestones_added"] == 0
    assert gen_data["tasks_added"] >= 1
    assert gen_data["suggestions_added"] == 0

    with Session(u_engine) as session:
        assert (
            session.scalars(select(Milestone).where(Milestone.project_id == w["project_id"])).all()
            == []
        )
        assert session.scalars(select(TaskMilestone)).all() == []

    # Assign second task (or create one for member) so both members must confirm
    plan0 = api.get(f"/api/v1/projects/{w['project_id']}/plan").json()["data"]
    assert plan0["milestones"] == []
    assert all(t["milestone_ids"] == [] for t in plan0["tasks"])
    mod_id = plan0["modules"][0]["id"]
    added_for_member = api.post(
        f"/api/v1/projects/{w['project_id']}/plan/tasks",
        {
            "title": "前端联调（无里程碑）",
            "module_id": mod_id,
            "assignee_ids": [str(member)],
            "milestone_ids": [],
            "weight": 50,
            "criteria": [{"text": "页面联调通过"}],
        },
    )
    assert added_for_member.status_code == 201, added_for_member.text
    member_task_id = added_for_member.json()["data"]["id"]
    leader_task_id = plan0["tasks"][0]["id"]

    # Rebalance to 100
    reb = api.post(f"/api/v1/projects/{w['project_id']}/plan/rebalance-weights", with_key=False)
    assert reb.status_code == 200 and reb.json()["data"]["root_weight_total"] == 100

    # 2) Read endpoints handle 0 milestones cleanly
    ms_list = api.get(f"/api/v1/projects/{w['project_id']}/milestones")
    assert ms_list.status_code == 200
    assert ms_list.json()["data"]["items"] == []

    ov = api.get(f"/api/v1/projects/{w['project_id']}/overview")
    assert ov.status_code == 200
    assert ov.json()["data"]["stats"]["milestone_count"] == 0
    assert ov.json()["data"]["next_milestone"] is None

    st0 = api.get(f"/api/v1/projects/{w['project_id']}/planning/unified-status").json()["data"]
    assert st0["counts"]["milestones"] == 0
    assert st0["issues"] == []
    assert st0["can_submit"] is True

    # 3) Unified submit -> member confirm -> freeze -> C execution start (all with 0 milestones!)
    sub = api.post(f"/api/v1/projects/{w['project_id']}/planning/submit", {}, with_key=False)
    assert sub.status_code == 200, sub.text
    assert sub.json()["data"]["state"] == "pending_confirmation"

    api.as_user(member)
    conf = api.post(f"/api/v1/projects/{w['project_id']}/planning/confirm", with_key=False)
    assert conf.status_code == 200, conf.text
    assert conf.json()["data"]["state"] == "frozen"
    assert conf.json()["data"]["counts"]["milestones"] == 0

    with Session(u_engine) as session:
        m_ver = session.get(Task, UUID(member_task_id)).lock_version
        l_ver = session.get(Task, UUID(leader_task_id)).lock_version

    start_m = api.post(
        f"/api/v1/tasks/{member_task_id}/start", {"expected_version": m_ver}, with_key=False
    )
    assert start_m.status_code == 200, start_m.text
    assert start_m.json()["data"]["status"] == "in_progress"

    api.as_user(leader)
    start_l = api.post(
        f"/api/v1/tasks/{leader_task_id}/start", {"expected_version": l_ver}, with_key=False
    )
    assert start_l.status_code == 200, start_l.text
    assert start_l.json()["data"]["status"] == "in_progress"

    # 4) Even when include_milestones=True, LLM returning milestones=[] creates 0 milestones
    with Session(u_engine) as session:
        w2 = _seed_independent_project(session, member_count=1)
        leader2 = session.get(User, w2["leader"])
        assert leader2 is not None
        mat2 = BProjectMaterial(
            id=uuid4(),
            project_id=w2["project_id"],
            kind="text",
            title="简版说明.md",
            text_content="只拆分任务，不设里程碑。",
            extract_status="ready",
            created_by=leader2.id,
        )
        session.add(mat2)
        session.commit()

        class EmptyMilestonesProvider:
            name = "test-llm"
            is_placeholder = False
            model = "test-model"
            last_usage = None

            def generate(self, feature, payload, *, timeout):
                return {
                    "modules": [{"name": "主模块", "description": "核心"}],
                    "requirements": [],
                    "milestones": [],
                    "tasks": [
                        {
                            "title": "独立完成任务",
                            "description": "无里程碑任务",
                            "module": "主模块",
                            "requirement_titles": [],
                            "milestone_titles": [],
                            "assignee_ids": [str(leader2.id)],
                            "priority": "medium",
                            "weight": 100,
                            "acceptance_criteria": ["完成验收"],
                        }
                    ],
                    "in_scope": "核心功能",
                    "out_of_scope": "",
                }

        res_empty = ai_blueprint_service.generate_and_apply_blueprint(
            session,
            leader2,
            w2["project_id"],
            get_verification_port(),
            provider=EmptyMilestonesProvider(),
            include_milestones=True,
        )
        session.commit()
        assert res_empty.milestones_added == 0
        assert res_empty.tasks_added == 1
        assert (
            session.scalars(select(Milestone).where(Milestone.project_id == w2["project_id"])).all()
            == []
        )

    # 5) Backward compatibility: POST /ai/generate-plan with omitted body works (defaults True)
    with Session(u_engine) as session:
        w3 = _seed_independent_project(session, member_count=1)
        session.add(
            BProjectMaterial(
                id=uuid4(),
                project_id=w3["project_id"],
                kind="text",
                title="兼容测试.md",
                text_content="无请求体调用 AI 蓝图生成。",
                extract_status="ready",
                created_by=w3["leader"],
            )
        )
        session.commit()
    api.as_user(w3["leader"])
    gen_no_body = api.post(f"/api/v1/projects/{w3['project_id']}/ai/generate-plan")
    assert gen_no_body.status_code == 200, gen_no_body.text
    assert gen_no_body.json()["data"]["tasks_added"] >= 1
