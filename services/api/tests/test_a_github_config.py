"""A5 GitHub App 公开配置接口（安装引导用）：已配置 / 未配置 / 权限校验。"""

from __future__ import annotations

import os
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import JSON, DefaultClause, MetaData, create_engine, event
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapper, Session
from sqlalchemy.pool import StaticPool

from app.api.auth import get_current_user
from app.db.base import Base
from app.db.models import Project, ProjectMember, User
from app.db.session import get_session
from app.main import app
from tests.b_fixtures import _user, b_postgres_schema, b_test_database_url


@pytest.fixture
def config_db(monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("APP_MODE", "dev")
    if os.getenv("B_TEST_DATABASE_URL"):
        with b_postgres_schema(b_test_database_url()) as pg_engine:
            with Session(pg_engine) as session:
                yield session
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
        now = datetime.now(UTC)
        for column in target.__table__.columns:
            if getattr(target, column.key, None) is not None:
                continue
            if column.primary_key and column.type.python_type is type(uuid4()):
                setattr(target, column.key, uuid4())
            elif column.key in {"created_at", "updated_at", "joined_at"}:
                setattr(target, column.key, now)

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
    with Session(engine) as session:
        yield session
    engine.dispose()


def _seed(session: Session) -> tuple[User, User, User, Project]:
    now = datetime.now(UTC)
    tag = uuid4().hex[:6]
    member = _user(session, tag=f"m_{tag}", role="student", index=1, now=now)
    outsider = _user(session, tag=f"o_{tag}", role="student", index=2, now=now)
    inactive = _user(session, tag=f"i_{tag}", role="student", index=3, now=now)
    inactive.status = "disabled"
    session.flush()
    project = Project(
        id=uuid4(),
        name="GitHub Config Project",
        course_id=None,
        group_id=None,
        visibility="members",
        lifecycle="active",
    )
    session.add(project)
    session.flush()
    session.add(
        ProjectMember(
            id=uuid4(),
            project_id=project.id,
            user_id=member.id,
            role="member",
        )
    )
    session.add(
        ProjectMember(
            id=uuid4(),
            project_id=project.id,
            user_id=inactive.id,
            role="member",
        )
    )
    session.commit()
    return member, outsider, inactive, project


def _call_config(session: Session, actor: User, project_id):
    def _override_session():
        yield session

    app.dependency_overrides[get_session] = _override_session
    app.dependency_overrides[get_current_user] = lambda: actor
    try:
        client = TestClient(app)
        return client.get(f"/api/v1/a/projects/{project_id}/github/config")
    finally:
        app.dependency_overrides.pop(get_session, None)
        app.dependency_overrides.pop(get_current_user, None)


def test_github_config_returns_install_url_when_configured(config_db, monkeypatch):
    member, _, _, project = _seed(config_db)
    monkeypatch.setenv("GITHUB_APP_ID", "123456")
    monkeypatch.setenv("GITHUB_APP_PRIVATE_KEY", "dummy-private-key")
    monkeypatch.setenv("GITHUB_APP_SLUG", "groupproof-app")

    res = _call_config(config_db, member, project.id)
    assert res.status_code == 200, res.text
    assert res.json()["data"] == {
        "configured": True,
        "app_slug": "groupproof-app",
        "install_url": "https://github.com/apps/groupproof-app/installations/new",
    }


def test_github_config_returns_unconfigured_when_env_missing(config_db, monkeypatch):
    member, _, _, project = _seed(config_db)
    monkeypatch.delenv("GITHUB_APP_ID", raising=False)
    monkeypatch.delenv("GITHUB_APP_PRIVATE_KEY", raising=False)
    monkeypatch.setenv("GITHUB_APP_SLUG", "groupproof-app")

    res = _call_config(config_db, member, project.id)
    assert res.status_code == 200, res.text
    assert res.json()["data"] == {
        "configured": False,
        "app_slug": None,
        "install_url": None,
    }


def test_github_config_rejects_outsider_and_inactive_member(config_db, monkeypatch):
    _, outsider, inactive, project = _seed(config_db)
    monkeypatch.setenv("GITHUB_APP_ID", "123456")
    monkeypatch.setenv("GITHUB_APP_PRIVATE_KEY", "dummy-private-key")
    monkeypatch.setenv("GITHUB_APP_SLUG", "groupproof-app")

    # Matches GET .../github/repos (require_project_read: 404 outsider, 403 inactive)
    outsider_res = _call_config(config_db, outsider, project.id)
    assert outsider_res.status_code == 404
    assert outsider_res.json()["error"]["code"] == "PROJECT_NOT_FOUND"

    inactive_res = _call_config(config_db, inactive, project.id)
    assert inactive_res.status_code == 403
    assert inactive_res.json()["error"]["code"] == "ACCOUNT_INACTIVE"
