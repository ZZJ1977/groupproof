"""PG16 tests for Teacher Workbench upgrades.

Covers auto-group import, visual analytics + privacy + report preview, and class notifications.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import (
    Course,
    CourseMember,
    FunctionalModule,
    Project,
    ProjectGroup,
    Task,
    TaskAssignee,
    User,
)
from app.modules.a.models import (
    ActivitySummary,
    FeishuChatLink,
    FeishuMessage,
    GithubActivity,
    GithubRepoLink,
    Notification,
)
from app.modules.c.discussion_models import Discussion
from app.modules.c.models import Evidence
from app.modules.d import reporting
from app.modules.d.models import (
    ContributionCalculation,
    ContributionItem,
    ContributionSnapshot,
    Report,
    ReportReview,
    ReportSnapshot,
)
from tests.b_fixtures import _user, b_api, b_postgres_schema, b_test_database_url, build_b_world


@pytest.fixture()
def pg_engine(monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("APP_MODE", "dev")
    monkeypatch.setenv("AI_PROVIDER", "fake")
    with b_postgres_schema(b_test_database_url()) as engine:
        yield engine


def _enroll_student(
    session: Session,
    course_id,
    *,
    tag: str,
    idx: int,
    name: str,
    student_id: str,
    email: str,
) -> User:
    now_dt = datetime.now(UTC)
    u = _user(session, tag=tag, role="student", index=idx, now=now_dt)
    u.name = name
    u.student_id = student_id
    u.email = email
    session.flush()
    session.add(
        CourseMember(
            id=uuid4(),
            course_id=course_id,
            user_id=u.id,
            role="student",
            status="active",
            joined_at=now_dt,
        )
    )
    session.flush()
    return u


def test_teacher_auto_group_import_long_wide_rules_and_permissions(pg_engine):
    with Session(pg_engine) as session:
        world = build_b_world(session)
        course = session.get(Course, world.course_id)
        assert course is not None
        course.max_group_size = 2

        s1 = _enroll_student(
            session,
            course.id,
            tag="imp",
            idx=10,
            name="Alice Chen",
            student_id="1240010",
            email="alice.chen@must.edu.mo",
        )
        s2 = _enroll_student(
            session,
            course.id,
            tag="imp",
            idx=11,
            name="Bob Lin",
            student_id="1240011",
            email="bob.lin@must.edu.mo",
        )
        s3 = _enroll_student(
            session,
            course.id,
            tag="imp",
            idx=12,
            name="Carol Wu",
            student_id="1240012",
            email="carol.wu@must.edu.mo",
        )
        s4 = _enroll_student(
            session,
            course.id,
            tag="imp",
            idx=13,
            name="David Zhou",
            student_id="1240013",
            email="david.zhou@must.edu.mo",
        )
        s5 = _enroll_student(
            session,
            course.id,
            tag="imp",
            idx=14,
            name="Evan Xu",
            student_id="1240014",
            email="evan.xu@must.edu.mo",
        )
        # Ambiguous name pair
        _enroll_student(
            session,
            course.id,
            tag="imp",
            idx=15,
            name="Same Name",
            student_id="1240015",
            email="same1@must.edu.mo",
        )
        _enroll_student(
            session,
            course.id,
            tag="imp",
            idx=16,
            name="Same Name",
            student_id="1240016",
            email="same2@must.edu.mo",
        )
        # Existing leader already in world.group_id
        already_grouped = session.get(User, world.leader_id)
        assert already_grouped is not None
        already_grouped.student_id = "1240001"
        session.commit()

        course_id = course.id
        teacher_id = world.teacher_id
        student_id_uid = s1.id
        s1_uid, s2_uid, s3_uid, s4_uid = s1.id, s2.id, s3.id, s4.id
        _ = s5

    with b_api(pg_engine) as api:
        # Student cannot import groups
        api.as_user(student_id_uid)
        denied = api.post(
            f"/api/v1/teacher/courses/{course_id}/groups/import",
            json={"raw_text": "Team Alpha, 1240010"},
        )
        assert denied.status_code == 403

        # Teacher imports mixed long + wide WeChat + error/skip rows (no Idempotency-Key required)
        api.as_user(teacher_id)
        table_text = "\n".join(
            [
                "group_name,student_identifier,role",
                "Team Alpha,1240010,member",
                "Team Alpha,bob.lin@must.edu.mo,leader",
                "Team Alpha,1240014,member",  # exceeds max_group_size=2 -> GROUP_FULL
                "Team Beta: Carol Wu(组长)、1240013",  # wide WeChat format + inline leader
                "Team Beta,1240012",  # duplicate in input -> skipped
                "Team Beta,1240001",  # already in another group -> skipped
                "Team Gamma,Same Name",  # ambiguous -> AMBIGUOUS_STUDENT
                "Team Gamma,9999999",  # unknown -> STUDENT_NOT_FOUND
            ]
        )
        resp = api.post(
            f"/api/v1/teacher/courses/{course_id}/groups/import",
            json={"text": table_text, "locale": "en"},
        )
        assert resp.status_code == 200, resp.text
        data = resp.json()["data"]

        assert data["summary"]["created_groups_count"] == 2
        assert data["summary"]["assigned_students_count"] == 4
        assert data["summary"]["skipped_count"] == 2
        assert data["summary"]["errors_count"] == 3

        created_by_name = {g["name"]: g for g in data["created_groups"]}
        assert set(created_by_name.keys()) == {"Team Alpha", "Team Beta"}
        # Explicit leader Bob on Team Alpha, explicit inline leader Carol on Team Beta
        assert created_by_name["Team Alpha"]["leader_id"] == str(s2_uid)
        assert created_by_name["Team Beta"]["leader_id"] == str(s3_uid)
        assert created_by_name["Team Alpha"]["member_count"] == 2
        assert created_by_name["Team Beta"]["member_count"] == 2

        err_codes = {e["code"] for e in data["errors"]}
        assert err_codes == {"GROUP_FULL", "AMBIGUOUS_STUDENT", "STUDENT_NOT_FOUND"}
        skip_reasons = {s["reason"] for s in data["skipped"]}
        assert skip_reasons == {"duplicate_in_input", "already_in_other_group"}

        # Re-importing same students into Team Alpha skips them as already_in_group
        resp2 = api.post(
            f"/api/v1/teacher/courses/{course_id}/groups/import",
            json={"raw_text": "Team Alpha,1240010", "locale": "en"},
        )
        assert resp2.status_code == 200
        d2 = resp2.json()["data"]
        assert d2["summary"]["assigned_students_count"] == 0
        assert d2["skipped"][0]["reason"] == "already_in_group"

    with Session(pg_engine) as session:
        notifs = session.scalars(
            select(Notification).where(
                Notification.recipient_id.in_([s1_uid, s2_uid, s3_uid, s4_uid])
            )
        ).all()
        assert len(notifs) >= 4
        assert any('team "Team Alpha"' in n.title for n in notifs)


def test_teacher_group_detail_analytics_report_preview_and_privacy_isolation(pg_engine):
    secret_feishu_body = "SECRET_RAW_FEISHU_CHAT_BODY_NEVER_LEAK"
    secret_discussion_body = "SECRET_PRIVATE_DISCUSSION_BODY_NEVER_LEAK"

    with Session(pg_engine) as session:
        world = build_b_world(session)
        leader = session.get(User, world.leader_id)
        member = session.get(User, world.student_ids[1])
        assert leader is not None and member is not None
        leader.name = "Alice Leader"
        leader.github_username = "alice_gh"
        member.name = "Bob Member"
        member.github_username = "bob_gh"

        project = session.get(Project, world.project_id)
        assert project is not None
        project.setup_status = "frozen"

        mod = FunctionalModule(
            id=uuid4(),
            project_id=project.id,
            owner_id=leader.id,
            name="Core Module",
            description="Core",
            sort_order=0,
        )
        session.add(mod)
        session.flush()

        t1 = Task(
            id=uuid4(),
            project_id=project.id,
            module_id=mod.id,
            created_by=leader.id,
            title="Build OAuth",
            description="OAuth",
            priority="high",
            weight=60,
            status="completed",
            progress_percent=100,
            lock_version=0,
        )
        t2 = Task(
            id=uuid4(),
            project_id=project.id,
            module_id=mod.id,
            created_by=member.id,
            title="Build Report",
            description="Report",
            priority="medium",
            weight=40,
            status="in_progress",
            progress_percent=50,
            lock_version=0,
        )
        session.add_all([t1, t2])
        session.flush()
        session.add_all(
            [
                TaskAssignee(
                    task_id=t1.id,
                    user_id=leader.id,
                    role="responsible",
                    assigned_at=datetime.now(UTC),
                ),
                TaskAssignee(
                    task_id=t2.id,
                    user_id=member.id,
                    role="responsible",
                    assigned_at=datetime.now(UTC),
                ),
            ]
        )

        # Formal evidence
        session.add(
            Evidence(
                id=uuid4(),
                project_id=project.id,
                task_id=t1.id,
                author_id=leader.id,
                title="OAuth commit proof",
                description="Verified commit",
                source_type="github",
                status="formal",
            )
        )

        # GitHub repo + commits + PR + CI run
        repo = GithubRepoLink(
            id=uuid4(),
            project_id=project.id,
            owner="acme",
            repo="gp",
            installation_id=99,
            default_branch="main",
            linked_by_id=leader.id,
        )
        session.add(repo)
        session.flush()
        session.add_all(
            [
                GithubActivity(
                    id=uuid4(),
                    project_id=project.id,
                    link_id=repo.id,
                    kind="commit",
                    external_id="sha111",
                    revision="sha111",
                    title="feat: oauth",
                    summary="oauth",
                    author_name="Alice Leader",
                    author_login="alice_gh",
                    author_user_id=leader.id,
                    occurred_at=datetime.now(UTC),
                    detail={"additions": 250, "deletions": 50},
                ),
                GithubActivity(
                    id=uuid4(),
                    project_id=project.id,
                    link_id=repo.id,
                    kind="pull_request",
                    external_id="pr-1",
                    revision="pr-1",
                    title="PR OAuth",
                    summary="PR",
                    state="merged",
                    author_name="Alice Leader",
                    author_login="alice_gh",
                    author_user_id=leader.id,
                    occurred_at=datetime.now(UTC),
                ),
                GithubActivity(
                    id=uuid4(),
                    project_id=project.id,
                    link_id=repo.id,
                    kind="ci_run",
                    external_id="ci-1",
                    revision="ci-1",
                    title="CI",
                    summary="CI",
                    state="success",
                    occurred_at=datetime.now(UTC),
                ),
            ]
        )

        # Frozen contribution snapshot
        calc = ContributionCalculation(
            id=uuid4(),
            project_id=project.id,
            formula_version="v2",
            basis_version="v1",
            calculated_by=leader.id,
            status="completed",
        )
        session.add(calc)
        session.flush()
        csnap = ContributionSnapshot(
            id=uuid4(),
            project_id=project.id,
            calculation_id=calc.id,
            version_no=2,
            status="frozen",
            created_by=leader.id,
            frozen_at=datetime.now(UTC),
        )
        session.add(csnap)
        session.flush()
        session.add_all(
            [
                ContributionItem(
                    id=uuid4(),
                    snapshot_id=csnap.id,
                    user_id=leader.id,
                    task_credit=60.0,
                    collaboration_credit=0.0,
                    share=60.0,
                    acceptance_rate=100.0,
                    status="formal",
                ),
                ContributionItem(
                    id=uuid4(),
                    snapshot_id=csnap.id,
                    user_id=member.id,
                    task_credit=40.0,
                    collaboration_credit=0.0,
                    share=40.0,
                    acceptance_rate=50.0,
                    status="formal",
                ),
            ]
        )

        # Feishu chat link + SECRET raw message + cached AI insights
        chat = FeishuChatLink(
            id=uuid4(),
            project_id=project.id,
            chat_id="oc_priv_chat_1",
            linked_by_id=leader.id,
        )
        session.add(chat)
        raw_msg = FeishuMessage(
            id=uuid4(),
            project_id=project.id,
            chat_id="oc_priv_chat_1",
            message_id="om_priv_1",
            sender_open_id="ou_alice",
            sender_type="user",
            msg_type="text",
            text=secret_feishu_body,
            content_hash="a" * 64,
            occurred_at=datetime.now(UTC),
        )
        session.add(raw_msg)
        session.flush()
        session.add(
            ActivitySummary(
                id=uuid4(),
                project_id=project.id,
                source_type="feishu_collab:en",
                source_id=project.id,
                source_revision="rev1",
                prompt_version="feishu-collab-v1",
                input_hash="b" * 64,
                status="ready",
                provider="fake",
                model="fake",
                is_placeholder=False,
                needs_human_review=True,
                generated_at=datetime.now(UTC),
                result_json={
                    "overview": "Team aligned on OAuth architecture.",
                    "items": [
                        {
                            "title": "OAuth architecture decision",
                            "category": "decision",
                            "status": "completed",
                            "summary": "Alice Leader finalized OAuth flow.",
                            "judgment_basis": "Confirmed by team.",
                            "confirmed_count": 2,
                            "confidence": 0.9,
                            "message_ids": [str(raw_msg.id)],
                            "linked_task_codes": [],
                        },
                        {
                            "title": "Division confirmation",
                            "category": "division_confirm",
                            "status": "completed",
                            "summary": "Bob Member owns reporting module.",
                            "judgment_basis": "Confirmed by team.",
                            "confirmed_count": 2,
                            "confidence": 0.9,
                            "message_ids": [str(raw_msg.id)],
                            "linked_task_codes": [],
                        },
                    ],
                },
            )
        )

        # Private discussion that must NEVER leak into teacher group detail
        session.add(
            Discussion(
                id=uuid4(),
                project_id=project.id,
                author_id=leader.id,
                title="Private team chat",
                body=secret_discussion_body,
            )
        )

        # Submitted 7-chapter Final Report
        report = Report(
            id=uuid4(),
            project_id=project.id,
            created_by=leader.id,
            status="submitted",
            includes_appendix=True,
        )
        session.add(report)
        session.flush()
        sections_map = {
            key: f"English content for chapter {key}." for key in reporting.CHAPTER_ORDER
        }
        rsnap = ReportSnapshot(
            id=uuid4(),
            report_id=report.id,
            created_by=leader.id,
            version_no=3,
            status="generated",
            data_snapshot={
                "sections": sections_map,
                "meta": {"locale": "en", "authoring_mode": "ai"},
            },
        )
        session.add(rsnap)
        session.flush()
        session.add(
            ReportReview(
                id=uuid4(),
                report_id=report.id,
                snapshot_id=rsnap.id,
                actor_id=leader.id,
                action="submitted",
                reason="Ready for grading",
            )
        )
        session.commit()

        course_id = world.course_id
        group_id = world.group_id
        project_id = project.id
        teacher_id = world.teacher_id
        leader_id = leader.id

    with b_api(pg_engine) as api:
        # 1. Teacher reads group detail with ?locale=en
        api.as_user(teacher_id)
        resp = api.get(f"/api/v1/teacher/classes/{course_id}/groups/{group_id}?locale=en")
        assert resp.status_code == 200, resp.text
        raw_payload = json.dumps(resp.json(), ensure_ascii=False)
        assert secret_feishu_body not in raw_payload
        assert secret_discussion_body not in raw_payload

        data = resp.json()["data"]
        analytics = data["analytics"]
        assert analytics is not None
        assert analytics["task_status_counts"]["total"] == 2
        assert analytics["task_status_counts"]["completed"] == 1
        assert analytics["task_status_counts"]["in_progress"] == 1
        assert analytics["code_summary"]["total_commits"] == 1
        assert analytics["code_summary"]["total_prs"] == 1
        assert analytics["code_summary"]["merged_prs"] == 1
        assert analytics["code_summary"]["net_lines"] == 200
        assert analytics["code_summary"]["ci_runs"] == 1
        assert analytics["code_summary"]["ci_passed"] == 1
        assert analytics["feishu_summary"]["linked_chats_count"] == 1
        assert analytics["feishu_summary"]["total_insights"] == 2
        assert analytics["feishu_summary"]["category_counts"] == {
            "decision": 1,
            "division_confirm": 1,
        }
        assert analytics["contribution_status"] == "frozen"
        assert analytics["contribution_version"] == 2

        by_uid = {m["user_id"]: m for m in analytics["members"]}
        assert by_uid[str(leader_id)]["formal_share"] == 60.0
        assert by_uid[str(leader_id)]["formal_evidence_count"] == 1
        assert by_uid[str(leader_id)]["commits"] == 1
        assert by_uid[str(leader_id)]["pull_requests"] == 1
        assert by_uid[str(leader_id)]["net_lines"] == 200
        assert by_uid[str(leader_id)]["feishu_insight_mentions"] == 1

        rp = data["report_preview"]
        assert rp is not None
        assert rp["status"] == "submitted"
        assert rp["version"] == 3
        assert len(rp["sections"]) == 7
        assert rp["sections"][0]["title"] == "1. Project Overview & Scope"
        assert rp["markdown_download_url"].endswith("/reports/versions/3/markdown")
        assert rp["export_request_url"].endswith("/reports/exports")
        assert rp["reviews"][0]["action"] == "submitted"

        # 2. Direct Feishu insights privacy isolation:
        # teacher gets empty raw messages[], while student member still receives hydrated messages
        t_ins = api.get(f"/api/v1/a/projects/{project_id}/feishu/insights?locale=en")
        assert t_ins.status_code == 200, t_ins.text
        t_items = t_ins.json()["data"]["items"]
        assert len(t_items) == 2
        assert all(item["messages"] == [] for item in t_items)
        assert secret_feishu_body not in t_ins.text

        api.as_user(leader_id)
        s_ins = api.get(f"/api/v1/a/projects/{project_id}/feishu/insights?locale=en")
        assert s_ins.status_code == 200, s_ins.text
        s_items = s_ins.json()["data"]["items"]
        assert len(s_items) == 2
        assert len(s_items[0]["messages"]) == 1
        assert secret_feishu_body in s_ins.text


def test_teacher_send_class_notification_scopes_and_history(pg_engine):
    with Session(pg_engine) as session:
        world = build_b_world(session)
        course_id = world.course_id
        group_id = world.group_id
        teacher_id = world.teacher_id
        grouped_ids = set(world.student_ids)

        ungrouped_1 = _enroll_student(
            session,
            course_id,
            tag="notif",
            idx=20,
            name="Ungrouped One",
            student_id="1240020",
            email="ung1@must.edu.mo",
        )
        ungrouped_2 = _enroll_student(
            session,
            course_id,
            tag="notif",
            idx=21,
            name="Ungrouped Two",
            student_id="1240021",
            email="ung2@must.edu.mo",
        )
        other_group = ProjectGroup(
            id=uuid4(),
            course_id=course_id,
            leader_id=None,
            name="Empty Team",
        )
        session.add(other_group)
        session.commit()

        ungrouped_ids = {ungrouped_1.id, ungrouped_2.id}
        all_student_ids = grouped_ids | ungrouped_ids

    with b_api(pg_engine) as api:
        # Student forbidden from sending or viewing sent history
        api.as_user(next(iter(ungrouped_ids)))
        assert (
            api.post(
                f"/api/v1/teacher/courses/{course_id}/notifications/send",
                json={"title": "Hi", "body": "Body", "target_scope": "all"},
            ).status_code
            == 403
        )
        assert api.get(f"/api/v1/teacher/courses/{course_id}/notifications/sent").status_code == 403

        api.as_user(teacher_id)
        # 1. Scope: all (4 grouped + 2 ungrouped = 6)
        r_all = api.post(
            f"/api/v1/teacher/courses/{course_id}/notifications/send",
            json={
                "title": "Midterm Demo Schedule",
                "body": "Please submit slides by Friday.",
                "target_scope": "all",
                "locale": "en",
            },
        )
        assert r_all.status_code == 201, r_all.text
        d_all = r_all.json()["data"]
        assert d_all["sent_count"] == 6
        assert d_all["recipients_count"] == 6

        # 2. Scope: group (4 members)
        r_grp = api.post(
            f"/api/v1/teacher/courses/{course_id}/notifications/send",
            json={
                "title": "Team Review Feedback",
                "body": "Great milestone progress.",
                "target_scope": "group",
                "group_id": str(group_id),
                "locale": "en",
            },
        )
        assert r_grp.status_code == 201, r_grp.text
        d_grp = r_grp.json()["data"]
        assert d_grp["sent_count"] == 4
        assert d_grp["group_name"] is not None

        # 3. Scope: ungrouped (2 students)
        r_ung = api.post(
            f"/api/v1/teacher/courses/{course_id}/notifications/send",
            json={
                "title": "Join a Team Soon",
                "body": "Formation closes tomorrow.",
                "target_scope": "ungrouped",
                "locale": "en",
            },
        )
        assert r_ung.status_code == 201, r_ung.text
        assert r_ung.json()["data"]["sent_count"] == 2

        # 4. List sent notifications
        sent_resp = api.get(f"/api/v1/teacher/courses/{course_id}/notifications/sent")
        assert sent_resp.status_code == 200, sent_resp.text
        sent_data = sent_resp.json()["data"]
        assert sent_data["can_send"] is True
        assert len(sent_data["items"]) == 3
        assert [item["target_scope"] for item in sent_data["items"]] == [
            "ungrouped",
            "group",
            "all",
        ]

    # Verify real rows landed in a_notifications for the exact recipients
    with Session(pg_engine) as session:
        all_rows = session.scalars(
            select(Notification).where(Notification.title.contains("Midterm Demo Schedule"))
        ).all()
        assert {r.recipient_id for r in all_rows} == all_student_ids

        grp_rows = session.scalars(
            select(Notification).where(Notification.title.contains("Team Review Feedback"))
        ).all()
        assert {r.recipient_id for r in grp_rows} == grouped_ids

        ung_rows = session.scalars(
            select(Notification).where(Notification.title.contains("Join a Team Soon"))
        ).all()
        assert {r.recipient_id for r in ung_rows} == ungrouped_ids
