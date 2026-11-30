"""Course whitelist & roster import tests (create, import, remove, settings, join, roster)."""

from __future__ import annotations

import os
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import JSON, DefaultClause, MetaData, create_engine, event, select, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapper, Session
from sqlalchemy.pool import StaticPool

from app.auth.models import SchoolEmailBinding
from app.db.base import Base
from app.db.models import CourseMember, CourseStaff
from app.modules.b.models import BCourseJoinPolicy, BCourseJoinRequest, BCourseWhitelistEntry
from tests.b_fixtures import (
    _user,
    add_student,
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
def setup(b_engine):
    with Session(b_engine) as session:
        world = build_b_world(session, max_group_size=4)
        other = build_b_world(session)
        ta = _user(
            session,
            tag=uuid4().hex[:8],
            role="ta",
            index=1,
            now=datetime.now(UTC),
            verified=True,
        )
        session.add(CourseStaff(course_id=world.course_id, user_id=ta.id, role="ta"))

        # Active students with distinct student_id / login email / verified school email
        stu_by_num = add_student(session)
        stu_by_num.student_id = "1240010001"

        stu_by_school_email = add_student(session)
        stu_by_school_email.student_id = "1240010002"
        binding = session.scalar(
            select(SchoolEmailBinding).where(SchoolEmailBinding.user_id == stu_by_school_email.id)
        )
        binding.school_email = "SchoolTwo@student.must.edu.mo"
        binding.school_email_normalized = "schooltwo@student.must.edu.mo"

        outsider = add_student(session)
        outsider.student_id = "1240019999"

        session.commit()
        ids = {
            "ta_id": ta.id,
            "stu_num_id": stu_by_num.id,
            "stu_num_sid": stu_by_num.student_id,
            "stu_email_id": stu_by_school_email.id,
            "stu_email": stu_by_school_email.email,
            "stu_school_email": "schooltwo@student.must.edu.mo",
            "outsider_id": outsider.id,
        }
    with b_api(b_engine) as api:
        yield api, world, other, ids


def _create_class_payload(**overrides):
    base = {
        "name": "软件工程白名单实验班",
        "semester": "2026-Autumn",
        "college": "创新工程学院",
        "project_deadline": (datetime.now(UTC) + timedelta(days=45)).isoformat(),
        "min_group_size": 1,
        "max_group_size": 5,
        "join_mode": "direct",
    }
    base.update(overrides)
    return base


def test_create_class_with_whitelist_auto_enables_links_and_keeps_invite(setup, b_engine):
    api, world, _other, ids = setup
    api.as_user(world.teacher_id)

    # Invalid entry (neither student_number nor email) -> 422
    bad = api.post(
        "/api/v1/teacher/classes",
        json=_create_class_payload(whitelist_entries=[{"name": "只有姓名"}]),
    )
    assert bad.status_code == 422

    # Non-empty whitelist_entries auto-enables whitelist and preserves invite code
    res = api.post(
        "/api/v1/teacher/classes",
        json=_create_class_payload(
            join_mode="approval",
            whitelist_entries=[
                {"name": "张三", "student_number": f" {ids['stu_num_sid'].lower()} "},
                {"name": "李四", "email": f"  {ids['stu_school_email'].upper()}  "},
                {"name": "未注册同学", "student_number": "1240018888", "email": "NEW@MUST.EDU.MO"},
                # Duplicate by email (case-insensitive) should be deduplicated
                {"name": "李四重复", "email": ids["stu_school_email"]},
            ],
        ),
    )
    assert res.status_code == 201, res.text
    created = res.json()["data"]
    cid = UUID(created["id"])
    assert created["invite_code"] and len(created["invite_code"]) >= 20
    assert created["join_url"] == f"/courses/join?code={created['invite_code']}"
    assert created["whitelist_enabled"] is True
    assert created["whitelist_count"] == 3

    settings = api.get(f"/api/v1/teacher/classes/{cid}/settings").json()["data"]
    assert settings["whitelist_enabled"] is True
    assert settings["whitelist_count"] == 3

    # Roster shows whitelist entries with joined=False before they join (even when linked)
    roster = api.get(f"/api/v1/teacher/classes/{cid}/roster").json()["data"]
    assert roster["whitelist_enabled"] is True
    assert roster["counts"]["whitelist"] == 3
    assert len(roster["whitelist"]) == 3
    by_name = {item["name"]: item for item in roster["whitelist"]}
    assert by_name["张三"]["user_id"] == str(ids["stu_num_id"])
    assert by_name["张三"]["joined"] is False
    assert by_name["李四"]["user_id"] == str(ids["stu_email_id"])
    assert by_name["李四"]["joined"] is False
    assert by_name["未注册同学"]["user_id"] is None
    assert by_name["未注册同学"]["email"] == "new@must.edu.mo"

    # Explicit whitelist_enabled=False overrides auto-enable
    res_off = api.post(
        "/api/v1/teacher/classes",
        json=_create_class_payload(
            whitelist_enabled=False,
            whitelist_entries=[{"name": "王五", "student_number": "1240017777"}],
        ),
    )
    assert res_off.status_code == 201, res_off.text
    assert res_off.json()["data"]["whitelist_enabled"] is False
    assert res_off.json()["data"]["whitelist_count"] == 1


def test_whitelist_import_dedup_remove_toggle_and_permissions(setup, b_engine):
    api, world, other, ids = setup
    cid = world.course_id

    # Student and other-course teacher are forbidden from reading or mutating whitelist
    for uid in (world.student_ids[0], other.teacher_id):
        api.as_user(uid)
        assert api.get(f"/api/v1/teacher/classes/{cid}/whitelist").status_code == 403
        assert (
            api.post(
                f"/api/v1/teacher/classes/{cid}/whitelist/import",
                json={"entries": [{"student_number": "1240010099"}]},
            ).status_code
            == 403
        )
        assert (
            api.patch(
                f"/api/v1/teacher/classes/{cid}/whitelist/settings",
                json={"whitelist_enabled": True},
            ).status_code
            == 403
        )

    # TA can read whitelist and roster, but gets 403 on write endpoints
    api.as_user(ids["ta_id"])
    wl_ta = api.get(f"/api/v1/teacher/classes/{cid}/whitelist")
    assert wl_ta.status_code == 200
    assert wl_ta.json()["data"] == {"whitelist_enabled": False, "items": []}
    assert (
        api.post(
            f"/api/v1/teacher/classes/{cid}/whitelist/import",
            json={"entries": [{"student_number": "1240010099"}]},
        ).status_code
        == 403
    )
    assert (
        api.patch(
            f"/api/v1/teacher/classes/{cid}/whitelist/settings",
            json={"whitelist_enabled": True},
        ).status_code
        == 403
    )

    # Teacher imports batch with duplicates (intra-batch and cross-batch)
    api.as_user(world.teacher_id)
    imp1 = api.post(
        f"/api/v1/teacher/classes/{cid}/whitelist/import",
        json={
            "entries": [
                {"name": "学生甲", "student_number": "S1001", "email": "A@MUST.EDU.MO"},
                {"name": "学生甲重复学号", "student_number": "s1001"},
                {"name": "学生乙", "email": "b@must.edu.mo"},
            ],
            "enable_whitelist": True,
        },
        key="import-1",
    )
    assert imp1.status_code == 200, imp1.text
    d1 = imp1.json()["data"]
    assert d1["added"] == 2
    assert d1["skipped"] == 1
    assert d1["total"] == 2
    assert d1["whitelist_enabled"] is True

    # Second import skips already-existing email/student_number
    imp2 = api.post(
        f"/api/v1/teacher/classes/{cid}/whitelist/import",
        json={
            "entries": [
                {"name": "重复邮箱", "email": "a@must.edu.mo"},
                {"name": "学生丙", "student_number": "S1003"},
            ],
        },
        key="import-2",
    )
    assert imp2.status_code == 200, imp2.text
    d2 = imp2.json()["data"]
    assert d2["added"] == 1
    assert d2["skipped"] == 1
    assert d2["total"] == 3
    assert d2["whitelist_enabled"] is True

    # Toggle whitelist_enabled off then on
    tog_off = api.patch(
        f"/api/v1/teacher/classes/{cid}/whitelist/settings",
        json={"whitelist_enabled": False},
    )
    assert tog_off.status_code == 200
    assert tog_off.json()["data"]["whitelist_enabled"] is False

    tog_on = api.patch(
        f"/api/v1/teacher/classes/{cid}/whitelist/settings",
        json={"whitelist_enabled": True},
    )
    assert tog_on.status_code == 200
    assert tog_on.json()["data"]["whitelist_enabled"] is True

    # TA cannot delete entry
    entry_id = d2["items"][0]["id"]
    api.as_user(ids["ta_id"])
    assert api.delete(f"/api/v1/teacher/classes/{cid}/whitelist/{entry_id}").status_code == 403

    # Teacher deletes entry; deleting unknown entry -> 404
    api.as_user(world.teacher_id)
    deleted = api.delete(f"/api/v1/teacher/classes/{cid}/whitelist/{entry_id}")
    assert deleted.status_code == 200
    assert deleted.json()["data"] == {"deleted": True, "entry_id": entry_id}
    assert api.delete(f"/api/v1/teacher/classes/{cid}/whitelist/{entry_id}").status_code == 404


def test_whitelist_join_enforcement_and_roster_joined_status(setup, b_engine):
    api, world, _other, ids = setup
    api.as_user(world.teacher_id)

    # Create approval-mode class with whitelist enabled for stu_num and stu_email
    res = api.post(
        "/api/v1/teacher/classes",
        json=_create_class_payload(
            join_mode="approval",
            whitelist_entries=[
                {"name": "白名单学号生", "student_number": ids["stu_num_sid"].lower()},
                {"name": "白名单校邮生", "email": ids["stu_school_email"].upper()},
            ],
        ),
    )
    assert res.status_code == 201, res.text
    created = res.json()["data"]
    cid = UUID(created["id"])
    invite_code = created["invite_code"]

    # 1. Whitelisted student matched by student_id bypasses approval queue
    api.as_user(ids["stu_num_id"])
    j1 = api.post("/api/v1/course-joins", json={"invite_code": invite_code})
    assert j1.status_code == 201, j1.text
    assert j1.json()["data"] == {"status": "joined", "course_id": str(cid), "request_id": None}

    # 2. Whitelisted student matched by verified SchoolEmailBinding bypasses approval queue
    api.as_user(ids["stu_email_id"])
    j2 = api.post("/api/v1/course-joins", json={"invite_code": invite_code})
    assert j2.status_code == 201, j2.text
    assert j2.json()["data"]["status"] == "joined"

    # 3. Non-whitelisted student in approval + whitelist mode -> pending join request
    api.as_user(ids["outsider_id"])
    j3 = api.post(
        "/api/v1/course-joins",
        json={"invite_code": invite_code, "message": "旁听申请"},
        key="outsider-approval",
    )
    assert j3.status_code == 201, j3.text
    assert j3.json()["data"]["status"] == "pending"
    with Session(b_engine) as session:
        req = session.scalar(
            select(BCourseJoinRequest).where(
                BCourseJoinRequest.course_id == cid,
                BCourseJoinRequest.user_id == ids["outsider_id"],
            )
        )
        assert req is not None and req.status == "pending"

    # 4. Roster now reflects joined=True for both whitelisted students & search q works
    api.as_user(world.teacher_id)
    roster_all = api.get(f"/api/v1/teacher/classes/{cid}/roster").json()["data"]
    assert roster_all["counts"]["all"] == 2
    assert roster_all["counts"]["whitelist"] == 2
    assert all(item["joined"] is True for item in roster_all["whitelist"])

    roster_q = api.get(f"/api/v1/teacher/classes/{cid}/roster", q="校邮生").json()["data"]
    assert roster_q["counts"]["whitelist"] == 2
    assert [item["name"] for item in roster_q["whitelist"]] == ["白名单校邮生"]

    # 5. Direct-mode + whitelist_enabled=True blocks non-whitelisted with 403 WHITELIST_REQUIRED
    direct_res = api.post(
        "/api/v1/teacher/classes",
        json=_create_class_payload(
            join_mode="direct",
            whitelist_entries=[{"name": "仅允许学号生", "student_number": ids["stu_num_sid"]}],
        ),
    )
    assert direct_res.status_code == 201
    direct_cls = direct_res.json()["data"]
    direct_cid = UUID(direct_cls["id"])
    direct_code = direct_cls["invite_code"]

    api.as_user(ids["outsider_id"])
    blocked = api.post(
        "/api/v1/course-joins",
        json={"invite_code": direct_code},
        key="outsider-direct-blocked",
    )
    assert blocked.status_code == 403
    assert blocked.json()["error"]["code"] == "WHITELIST_REQUIRED"

    # When teacher disables whitelist, outsider can join directly
    api.as_user(world.teacher_id)
    off = api.patch(
        f"/api/v1/teacher/classes/{direct_cid}/whitelist/settings",
        json={"whitelist_enabled": False},
    )
    assert off.status_code == 200
    assert off.json()["data"]["whitelist_enabled"] is False

    api.as_user(ids["outsider_id"])
    allowed = api.post(
        "/api/v1/course-joins",
        json={"invite_code": direct_code},
        key="outsider-direct-allowed",
    )
    assert allowed.status_code == 201
    assert allowed.json()["data"]["status"] == "joined"


def test_whitelist_disabled_preserves_approval_behavior_and_delete_class_cleans_up(setup, b_engine):
    api, world, _other, ids = setup
    api.as_user(world.teacher_id)

    # Class with whitelist_enabled=False and join_mode="approval" + whitelist entry:
    # must preserve existing approval behavior (not bypass approval).
    res = api.post(
        "/api/v1/teacher/classes",
        json=_create_class_payload(
            join_mode="approval",
            whitelist_enabled=False,
            whitelist_entries=[{"name": "学号生", "student_number": ids["stu_num_sid"]}],
        ),
    )
    assert res.status_code == 201
    created = res.json()["data"]
    cid = UUID(created["id"])

    api.as_user(ids["stu_num_id"])
    pending = api.post("/api/v1/course-joins", json={"invite_code": created["invite_code"]})
    assert pending.status_code == 201
    assert pending.json()["data"]["status"] == "pending"

    # Empty class with whitelist entries can be ended and deleted cleanly
    api.as_user(world.teacher_id)
    end_res = api.post(
        f"/api/v1/teacher/classes/{cid}/end",
        json={"reason": "清理测试班级", "expected_version": created["lock_version"]},
    )
    assert end_res.status_code == 200
    del_res = api.delete(f"/api/v1/teacher/classes/{cid}")
    assert del_res.status_code == 200
    assert del_res.json()["data"]["deleted"] is True

    with Session(b_engine) as session:
        assert (
            session.scalar(
                select(BCourseWhitelistEntry).where(BCourseWhitelistEntry.course_id == cid)
            )
            is None
        )
        assert session.get(BCourseJoinPolicy, cid) is None
        assert session.scalar(select(CourseMember).where(CourseMember.course_id == cid)) is None
