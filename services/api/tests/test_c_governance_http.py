from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
import test_c_governance as governance_tests
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.auth import get_current_user
from app.api.errors import install_exception_handlers
from app.db.session import get_session
from app.modules.a.models import AiUsageEvent, AuditEvent
from app.modules.c.governance_ports import get_authorization_port
from app.modules.c.governance_read_ports import (
    UnavailableGovernanceReadPort,
    get_governance_read_port,
)
from app.modules.c.governance_read_router import router as read_router
from app.modules.c.governance_router import router

db = governance_tests.db
scope = governance_tests.scope


@pytest.fixture()
def app(db, scope):
    db.commit()
    app = FastAPI()
    app.include_router(router, prefix="/api/v1")
    app.include_router(read_router, prefix="/api/v1")
    install_exception_handlers(app)

    @app.middleware("http")
    async def context(request, next_handler):
        request.state.request_id = "governance-test"
        response = await next_handler(request)
        response.headers["Cache-Control"] = "private, no-store"
        return response

    app.dependency_overrides[get_session] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: scope.users["admin"]
    return app


@pytest.fixture()
def client(app):
    with TestClient(app) as client:
        yield client


def test_http_course_create_publish_invite_and_end(client, scope):
    result = client.post(
        "/api/v1/admin/courses",
        json=governance_tests.course_command(scope).model_dump(mode="json"),
        headers={"Idempotency-Key": "http-create"},
    )
    assert result.status_code == 201, result.text
    row = result.json()["data"]
    assert row["invite_code"] is None
    url = f"/api/v1/admin/courses/{row['id']}"
    published = client.post(
        url + "/transitions",
        json={"action": "publish", "expected_version": 0, "reason": "Ready"},
        headers={"Idempotency-Key": "http-publish"},
    )
    assert published.status_code == 200, published.text
    code = published.json()["data"]["invite_code"]
    assert code and client.get(url).json()["data"]["invite_code"] == code
    assert client.get(url).headers["cache-control"] == "private, no-store"
    listing = client.get("/api/v1/admin/courses?status=active&q=COURSE-NEW").json()["data"]
    assert listing["total"] == 1 and "invite_code" not in listing["items"][0]
    ended = client.post(
        url + "/transitions",
        json={"action": "end", "expected_version": 1, "reason": "Finished"},
        headers={"Idempotency-Key": "http-end"},
    )
    assert ended.status_code == 200 and ended.json()["data"]["invite_revoked_at"]


def test_http_access_default_unavailable_then_fixture_approval(client, app, scope):
    app.dependency_overrides[get_current_user] = lambda: scope.users["author"]
    body = governance_tests.request_command(scope).model_dump(mode="json")
    result = client.post(
        "/api/v1/me/access-requests", json=body, headers={"Idempotency-Key": "http-request"}
    )
    # A 的真实授权端口已接入：申请人看不到的目标和“不存在”一样返回 404，不再是 503。
    assert result.status_code == 404 and result.json()["error"]["code"] == "ACCESS_TARGET_NOT_FOUND"
    port = governance_tests.AuthorizationFixture()
    app.dependency_overrides[get_authorization_port] = lambda: port
    result = client.post(
        "/api/v1/me/access-requests", json=body, headers={"Idempotency-Key": "http-request"}
    )
    assert result.status_code == 201, result.text
    row = result.json()["data"]
    assert client.get("/api/v1/me/access-requests").json()["data"]["total"] == 1
    assert client.get("/api/v1/admin/access-requests").status_code == 403
    app.dependency_overrides[get_current_user] = lambda: scope.users["admin"]
    url = f"/api/v1/admin/access-requests/{row['id']}"
    response = client.post(
        url + "/decisions",
        json=governance_tests.approval(row).model_dump(mode="json"),
        headers={"Idempotency-Key": "http-approve"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["data"]["status"] == "approved"
    assert (
        client.get(url).json()["data"]["authorization_state"]
        == "receipt_recorded_current_access_not_checked"
    )


@pytest.mark.parametrize(
    ("suffix", "status"), [("/admin/audit-logs", 200), ("/admin/ai-usage?days=7", 200)]
)
def test_http_a_read_ports_and_admin_only(client, app, scope, suffix, status):
    assert client.get("/api/v1" + suffix).status_code == status
    app.dependency_overrides[get_current_user] = lambda: scope.users["teacher"]
    assert client.get("/api/v1" + suffix).status_code == 403


def test_http_audit_logs_unavailable_port_returns_503(client, app):
    app.dependency_overrides[get_governance_read_port] = lambda: UnavailableGovernanceReadPort()
    listing = client.get("/api/v1/admin/audit-logs")
    assert listing.status_code == 503
    assert listing.json()["error"]["code"] == "AUDIT_SOURCE_UNAVAILABLE"
    detail = client.get(f"/api/v1/admin/audit-logs/{uuid4()}")
    assert detail.status_code == 503
    assert detail.json()["error"]["code"] == "AUDIT_SOURCE_UNAVAILABLE"


def test_http_audit_logs_filters_sorting_redaction_and_detail(db, scope, client, app):
    base_time = datetime(2026, 11, 15, 10, 0, tzinfo=UTC)
    tie_id_a, tie_id_b = sorted((uuid4(), uuid4()), key=str)
    redacted_id = uuid4()
    denied_id = uuid4()
    older_id = uuid4()

    db.add_all(
        [
            AuditEvent(
                id=tie_id_b,
                occurred_at=base_time,
                actor_id=scope.users["admin"].id,
                actor_role="admin",
                action="course.published",
                target_type="course",
                target_id=str(scope.course.id),
                before_json={"status": "draft", "lock_version": 0},
                after_json={"status": "active", "lock_version": 1},
                reason="Ready for students",
                result="success",
            ),
            AuditEvent(
                id=tie_id_a,
                occurred_at=base_time,
                actor_id=scope.users["admin"].id,
                actor_role="admin",
                action="course.published",
                target_type="course",
                target_id=str(scope.course.id),
                before_json={"status": "draft"},
                after_json={"status": "active"},
                reason="",
                result="success",
            ),
            AuditEvent(
                id=redacted_id,
                occurred_at=base_time - timedelta(minutes=1),
                actor_id=None,
                actor_role=None,
                action="project.plan.frozen",
                target_type="plan_version",
                target_id="legacy-plan-v2",
                before_json={"version_no": 1, "raw_email": "alice@example.com", "body": "secret"},
                after_json={"version_no": 2, "nested": {"token": "abc"}},
                reason="Contact alice@example.com with secret-token-123",
                result="success",
            ),
            AuditEvent(
                id=denied_id,
                occurred_at=base_time - timedelta(minutes=2),
                actor_id=scope.users["teacher"].id,
                actor_role="teacher",
                action="access.grant.revoked",
                target_type="access_grant",
                target_id="grant-non-uuid-99",
                before_json=["unexpected-list"],
                after_json=None,
                reason=None,
                result="denied",
            ),
            AuditEvent(
                id=older_id,
                occurred_at=base_time - timedelta(hours=2),
                actor_id=scope.users["admin"].id,
                actor_role="admin",
                action="course.published.extra",
                target_type="course",
                target_id=str(scope.course.id),
                before_json=None,
                after_json=None,
                reason=None,
                result="failure",
            ),
        ]
    )
    db.commit()

    # Default ordering: occurred_at DESC, id ASC; pagination + out-of-range page.
    page1 = client.get("/api/v1/admin/audit-logs", params={"page": 1, "page_size": 2})
    assert page1.status_code == 200, page1.text
    p1 = page1.json()["data"]
    assert p1["total"] == 5
    assert [row["id"] for row in p1["items"]] == [str(tie_id_a), str(tie_id_b)]

    page3 = client.get("/api/v1/admin/audit-logs", params={"page": 3, "page_size": 2})
    assert page3.status_code == 200
    assert [row["id"] for row in page3.json()["data"]["items"]] == [str(older_id)]

    empty_page = client.get("/api/v1/admin/audit-logs", params={"page": 4, "page_size": 2})
    assert empty_page.status_code == 200
    assert empty_page.json()["data"] == {"items": [], "total": 5, "page": 4, "page_size": 2}

    # Exact action filter (must not match prefix) + inclusive until with timezone offset.
    exact = client.get(
        "/api/v1/admin/audit-logs",
        params={
            "action": "course.published",
            "actor_id": str(scope.users["admin"].id),
            "actor_role": "admin",
            "target_type": "course",
            "target_id": str(scope.course.id),
            "since": "2026-11-15T18:00:00+08:00",
            "until": "2026-11-15T18:00:00+08:00",
        },
    )
    assert exact.status_code == 200, exact.text
    exact_items = exact.json()["data"]["items"]
    assert len(exact_items) == 2
    assert exact_items[0]["reason"] is None
    assert exact_items[1]["reason"] == "[redacted]"

    # Denied result + non-UUID target_id + list before_json redaction.
    denied = client.get(
        "/api/v1/admin/audit-logs",
        params={
            "result": "denied",
            "target_type": "access_grant",
            "target_id": "grant-non-uuid-99",
        },
    )
    assert denied.status_code == 200, denied.text
    (denied_row,) = denied.json()["data"]["items"]
    assert denied_row["id"] == str(denied_id)
    assert denied_row["before"] == {} and denied_row["after"] == {}
    assert denied_row["metadata_redacted"] is True
    assert denied_row["reason"] is None

    # Nullable actor_id/actor_role + strict privacy redaction on list & detail.
    detail = client.get(f"/api/v1/admin/audit-logs/{redacted_id}")
    assert detail.status_code == 200, detail.text
    item = detail.json()["data"]
    assert item["actor_id"] is None and item["actor_role"] is None
    assert item["before"] == {"version_no": 1}
    assert item["after"] == {"version_no": 2}
    assert item["metadata_redacted"] is True
    assert item["reason"] == "[redacted]"
    assert "alice@example.com" not in detail.text
    assert "secret-token-123" not in detail.text

    # Missing record -> 404; non-admin -> 403.
    missing = client.get(f"/api/v1/admin/audit-logs/{uuid4()}")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "AUDIT_LOG_NOT_FOUND"

    app.dependency_overrides[get_current_user] = lambda: scope.users["teacher"]
    assert client.get(f"/api/v1/admin/audit-logs/{redacted_id}").status_code == 403


def test_http_audit_logs_supports_all_30_target_types(db, scope, client):
    target_types = (
        "course",
        "project",
        "task",
        "evidence",
        "user",
        "group",
        "project_group",
        "milestone",
        "milestone_deliverable",
        "plan_version",
        "baseline_version",
        "functional_module",
        "requirement",
        "requirement_conflict",
        "task_suggestion",
        "access_request",
        "access_grant",
        "github_repo_link",
        "feishu_chat_link",
        "feishu_attachment",
        "course_announcement",
        "course_appeal",
        "course_folder",
        "course_material",
        "course_member",
        "course_join_request",
        "course_staff",
        "group_invitation",
        "leader_change_request",
        "membership_change",
    )
    assert len(target_types) == 30
    now = datetime(2026, 11, 16, 12, 0, tzinfo=UTC)
    for idx, target_type in enumerate(target_types):
        db.add(
            AuditEvent(
                id=uuid4(),
                occurred_at=now + timedelta(seconds=idx),
                actor_id=scope.users["admin"].id,
                actor_role="admin",
                action=f"{target_type}.updated",
                target_type=target_type,
                target_id=f"{target_type}-{idx}",
                before_json=None,
                after_json={"status": "active"},
                reason=None,
                result="success",
            )
        )
    db.commit()

    all_rows = client.get("/api/v1/admin/audit-logs", params={"page_size": 50})
    assert all_rows.status_code == 200, all_rows.text
    assert all_rows.json()["data"]["total"] == 30

    filtered = client.get("/api/v1/admin/audit-logs", params={"target_type": "github_repo_link"})
    assert filtered.status_code == 200
    assert filtered.json()["data"]["total"] == 1
    assert filtered.json()["data"]["items"][0]["target_type"] == "github_repo_link"


def test_http_governance_writes_record_audit_events(client, app, scope):
    created = client.post(
        "/api/v1/admin/courses",
        json=governance_tests.course_command(scope, code="COURSE-AUDIT-1").model_dump(mode="json"),
        headers={"Idempotency-Key": "audit-course-create"},
    )
    assert created.status_code == 201
    course_id = created.json()["data"]["id"]
    assert (
        client.post(
            f"/api/v1/admin/courses/{course_id}/transitions",
            json={"action": "publish", "expected_version": 0, "reason": "Publish audited course"},
            headers={"Idempotency-Key": "audit-course-publish"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/v1/admin/courses/{course_id}/transitions",
            json={"action": "end", "expected_version": 1, "reason": "End audited course"},
            headers={"Idempotency-Key": "audit-course-end"},
        ).status_code
        == 200
    )

    port = governance_tests.AuthorizationFixture()
    app.dependency_overrides[get_authorization_port] = lambda: port
    app.dependency_overrides[get_current_user] = lambda: scope.users["author"]
    req = client.post(
        "/api/v1/me/access-requests",
        json=governance_tests.request_command(scope).model_dump(mode="json"),
        headers={"Idempotency-Key": "audit-access-req"},
    )
    assert req.status_code == 201
    req_data = req.json()["data"]
    app.dependency_overrides[get_current_user] = lambda: scope.users["admin"]
    decided = client.post(
        f"/api/v1/admin/access-requests/{req_data['id']}/decisions",
        json=governance_tests.approval(req_data).model_dump(mode="json"),
        headers={"Idempotency-Key": "audit-access-approve"},
    )
    assert decided.status_code == 200

    logs = client.get("/api/v1/admin/audit-logs", params={"page_size": 20})
    assert logs.status_code == 200, logs.text
    items = logs.json()["data"]["items"]
    actions = {row["action"] for row in items}
    assert {"course.created", "course.published", "course.ended", "access.approved"} <= actions
    for row in items:
        assert row["reason"] == "[redacted]"
        assert row["metadata_redacted"] is False


def test_usage_dashboard_reads_all_a_pages_and_preserves_missing_fees(db, scope, client):
    when = datetime.now(UTC) - timedelta(minutes=1)
    feature = "verification"
    for index in range(103):
        db.add(
            AiUsageEvent(
                id=uuid4(),
                user_id=scope.users["admin"].id,
                occurred_at=when,
                feature=feature,
                model="fixture" if index < 102 else "other",
                success=index != 0,
                input_tokens=4 if index else None,
                output_tokens=2 if index else None,
                cost=Decimal("0.001") if index else None,
                currency="USD" if index else None,
            )
        )
    db.commit()
    response = client.get("/api/v1/admin/ai-usage", params={"model": "fixture", "feature": feature})
    assert response.status_code == 200, response.text
    summary = response.json()["data"]
    assert summary["requests"] == 102 and summary["failed"] == 1
    assert summary["unpriced_requests"] == summary["incomplete_token_records"] == 1
    assert Decimal(summary["cost_by_currency"]["USD"]) == Decimal("0.101")
    assert summary["input_tokens"] == 404 and summary["output_tokens"] == 202
    assert len(summary["by_model"]) == 1 and summary["by_model"][0]["key"] == "fixture"


def test_http_strict_schemas_and_uuid_validation(client, scope):
    command = governance_tests.course_command(scope).model_dump(mode="json")
    assert client.post("/api/v1/admin/courses", json=command).status_code == 422
    assert (
        client.post(
            "/api/v1/admin/courses",
            json={**command, "status": "active"},
            headers={"Idempotency-Key": "invalid"},
        ).status_code
        == 422
    )
    assert client.get("/api/v1/admin/courses/mock-course").status_code == 422
    assert client.get("/api/v1/admin/ai-usage?days=8").status_code == 422
    assert client.get("/api/v1/admin/audit-logs?since=2026-01-01T00:00:00").status_code == 422


def test_governance_openapi_has_typed_responses(app):
    spec = app.openapi()
    operations = [
        op
        for path in spec["paths"].values()
        for method, op in path.items()
        if method in {"get", "post"}
    ]
    shared_audit = spec["paths"]["/api/v1/admin/shared-audit-events"]
    assert set(shared_audit) == {"get"}
    assert len(operations) == 13
    for op in operations:
        success = op["responses"].get("201", op["responses"].get("200"))
        assert "$ref" in success["content"]["application/json"]["schema"]
    for command in ["CreateCourse", "CreateAccessRequest", "DecideAccessRequest", "AccessScope"]:
        assert spec["components"]["schemas"][command]["additionalProperties"] is False
