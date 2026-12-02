"""B-6 HTTP routes (mounted under /api/v1): page 10 task planning."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request

from app.modules.b import (
    code_discovery_service,
    code_progress_service,
    planning_service,
    unified_planning_service,
)
from app.modules.b.common import (
    ERROR_RESPONSES,
    CurrentUser,
    Database,
    IdempotencyKey,
    envelope,
    private_response,
    run_command,
)
from app.modules.b.planning_schemas import (
    AdoptCodeDiscoveryRequest,
    AdoptSuggestion,
    ApproveCodeDiscoveryRequest,
    ConfirmAssignment,
    DeleteTask,
    DismissCodeDiscoveryRequest,
    ForceFreezePlan,
    FreezePlan,
    ScanCodeDiscoveriesRequest,
    TaskInput,
    UnifiedForceFreezeRequest,
    UnifiedSubmitRequest,
    UnlockPlan,
    UpdateTask,
)
from app.modules.b.ports import VerificationPort, get_verification_port

Verification = Annotated[VerificationPort, Depends(get_verification_port)]
OptionalIdempotencyKey = Annotated[
    str | None, Header(alias="Idempotency-Key", min_length=1, max_length=128)
]

router = APIRouter(
    tags=["b-planning"], dependencies=[Depends(private_response)], responses=ERROR_RESPONSES
)


def _write(session, request, user, key, operation, payload, execute, status_code=200):
    return run_command(
        session,
        request,
        actor=user,
        operation=operation,
        idempotency_key=key,
        payload=payload,
        execute=execute,
        status_code=status_code,
    )


@router.get("/projects/{project_id}/plan")
def plan(project_id: UUID, request: Request, session: Database, user: CurrentUser):
    return envelope(planning_service.plan_view(session, user, project_id), request)


@router.post("/projects/{project_id}/plan/tasks", status_code=201)
def create_task(
    project_id: UUID,
    command: TaskInput,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: IdempotencyKey,
    verification: Verification,
):
    return _write(
        session,
        request,
        user,
        key,
        f"plan.task.create:{project_id}",
        command.model_dump(mode="json"),
        lambda: planning_service.create_task(
            session, user, project_id, command, verification, request
        ),
        201,
    )


@router.put("/projects/{project_id}/plan/tasks/{task_id}")
def update_task(
    project_id: UUID,
    task_id: UUID,
    command: UpdateTask,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: IdempotencyKey,
    verification: Verification,
):
    return _write(
        session,
        request,
        user,
        key,
        f"plan.task.update:{task_id}",
        command.model_dump(mode="json"),
        lambda: planning_service.update_task(
            session, user, project_id, task_id, command, verification, request
        ),
    )


@router.delete("/projects/{project_id}/plan/tasks/{task_id}")
def delete_task(
    project_id: UUID,
    task_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: IdempotencyKey,
    expected_version: Annotated[int, Query(ge=0)],
):
    command = DeleteTask(expected_version=expected_version)
    return _write(
        session,
        request,
        user,
        key,
        f"plan.task.delete:{task_id}",
        command.model_dump(mode="json"),
        lambda: planning_service.delete_task(session, user, project_id, task_id, command, request),
    )


@router.get("/projects/{project_id}/plan/tasks/{task_id}/versions")
def task_versions(
    project_id: UUID, task_id: UUID, request: Request, session: Database, user: CurrentUser
):
    return envelope(planning_service.task_versions(session, user, project_id, task_id), request)


@router.post("/projects/{project_id}/plan/confirmations/me")
def confirm_mine(
    project_id: UUID,
    command: ConfirmAssignment,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: IdempotencyKey,
):
    return _write(
        session,
        request,
        user,
        key,
        f"plan.confirm:{project_id}",
        command.model_dump(mode="json"),
        lambda: planning_service.confirm_mine(session, user, project_id, command, request),
    )


@router.post("/projects/{project_id}/plan/rebalance-weights")
def rebalance_weights(
    project_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: OptionalIdempotencyKey = None,
):
    return _write_optional_idempotency(
        session,
        request,
        user,
        key,
        f"plan.rebalance_weights:{project_id}",
        {},
        lambda: planning_service.rebalance_weights(session, user, project_id, request),
    )


@router.post("/projects/{project_id}/plan/freeze")
def freeze(
    project_id: UUID,
    command: FreezePlan,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: IdempotencyKey,
):
    return _write(
        session,
        request,
        user,
        key,
        f"plan.freeze:{project_id}",
        command.model_dump(mode="json"),
        lambda: planning_service.freeze(session, user, project_id, command, request),
    )


@router.post("/projects/{project_id}/plan/force-freeze")
def force_freeze_plan(
    project_id: UUID,
    command: ForceFreezePlan,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: OptionalIdempotencyKey = None,
):
    return _write_optional_idempotency(
        session,
        request,
        user,
        key,
        f"plan.force_freeze:{project_id}",
        command.model_dump(mode="json"),
        lambda: planning_service.force_freeze_plan(session, user, project_id, command, request),
    )


@router.get("/projects/{project_id}/planning/unified-status")
def unified_planning_status(
    project_id: UUID, request: Request, session: Database, user: CurrentUser
):
    return envelope(unified_planning_service.unified_status(session, user, project_id), request)


@router.post("/projects/{project_id}/planning/submit")
def unified_planning_submit(
    project_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    command: UnifiedSubmitRequest | None = None,
    key: OptionalIdempotencyKey = None,
):
    cmd = command if command is not None else UnifiedSubmitRequest()
    return _write_optional_idempotency(
        session,
        request,
        user,
        key,
        f"planning.unified.submit:{project_id}",
        cmd.model_dump(mode="json"),
        lambda: unified_planning_service.submit(session, user, project_id, cmd, request),
    )


@router.post("/projects/{project_id}/planning/confirm")
def unified_planning_confirm(
    project_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: OptionalIdempotencyKey = None,
):
    return _write_optional_idempotency(
        session,
        request,
        user,
        key,
        f"planning.unified.confirm:{project_id}",
        {},
        lambda: unified_planning_service.confirm(session, user, project_id, request),
    )


@router.post("/projects/{project_id}/planning/force-freeze")
def unified_planning_force_freeze(
    project_id: UUID,
    command: UnifiedForceFreezeRequest,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: OptionalIdempotencyKey = None,
):
    return _write_optional_idempotency(
        session,
        request,
        user,
        key,
        f"planning.unified.force_freeze:{project_id}",
        command.model_dump(mode="json"),
        lambda: unified_planning_service.force_freeze(session, user, project_id, command, request),
    )


@router.post("/projects/{project_id}/plan/unlock")
def unlock(
    project_id: UUID,
    command: UnlockPlan,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: IdempotencyKey,
):
    return _write(
        session,
        request,
        user,
        key,
        f"plan.unlock:{project_id}",
        command.model_dump(mode="json"),
        lambda: planning_service.unlock(session, user, project_id, command, request),
    )


@router.get("/projects/{project_id}/plan/suggestions")
def suggestions(
    project_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    status: str = "pending",
):
    return envelope(planning_service.list_suggestions(session, user, project_id, status), request)


@router.post("/projects/{project_id}/plan/suggestions")
def generate_suggestions(
    project_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: IdempotencyKey,
    locale: str | None = Query(default=None, max_length=16),
):
    payload = {"locale": locale} if locale else {}
    return _write(
        session,
        request,
        user,
        key,
        f"plan.suggest:{project_id}",
        payload,
        lambda: planning_service.generate_suggestions(
            session, user, project_id, None, request, locale=locale
        ),
    )


@router.post("/projects/{project_id}/plan/suggestions/{suggestion_id}/adopt", status_code=201)
def adopt_suggestion(
    project_id: UUID,
    suggestion_id: UUID,
    command: AdoptSuggestion,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: IdempotencyKey,
    verification: Verification,
):
    return _write(
        session,
        request,
        user,
        key,
        f"plan.suggestion.adopt:{suggestion_id}",
        command.model_dump(mode="json"),
        lambda: planning_service.adopt_suggestion(
            session, user, project_id, suggestion_id, command, verification, request
        ),
        201,
    )


@router.post("/projects/{project_id}/plan/suggestions/{suggestion_id}/dismiss")
def dismiss_suggestion(
    project_id: UUID,
    suggestion_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: IdempotencyKey,
):
    return _write(
        session,
        request,
        user,
        key,
        f"plan.suggestion.dismiss:{suggestion_id}",
        {},
        lambda: planning_service.dismiss_suggestion(
            session, user, project_id, suggestion_id, request
        ),
    )


@router.post("/projects/{project_id}/tasks/sync-code-progress")
def sync_code_progress(
    project_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    key: IdempotencyKey,
    locale: str | None = Query(default=None, max_length=16),
):
    payload = {"locale": locale} if locale else {}
    return _write(
        session,
        request,
        user,
        key,
        f"tasks.code_progress.sync:{project_id}",
        payload,
        lambda: code_progress_service.sync_task_code_progress(
            session,
            project_id,
            actor=user,
            require_member_auth=True,
            locale=locale,
            request=request,
        ),
    )


def _write_optional_idempotency(
    session, request, user, key: str | None, operation: str, payload: dict, execute
):
    if key:
        return _write(session, request, user, key, operation, payload, execute)
    try:
        data = execute()
        session.commit()
    except Exception:
        session.rollback()
        raise
    return envelope(data, request)


@router.get("/projects/{project_id}/plan/code-discoveries")
def list_code_discoveries(
    project_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
):
    return envelope(
        code_discovery_service.list_code_discoveries(session, user, project_id), request
    )


@router.post("/projects/{project_id}/plan/code-discoveries")
def scan_code_discoveries(
    project_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    command: ScanCodeDiscoveriesRequest | None = None,
    key: OptionalIdempotencyKey = None,
    locale: str | None = Query(default=None, max_length=16),
):
    payload = command.model_dump(mode="json") if command is not None else {}
    if locale and not payload.get("locale"):
        payload["locale"] = locale
    return _write_optional_idempotency(
        session,
        request,
        user,
        key,
        f"plan.code_discovery.scan:{project_id}",
        payload,
        lambda: code_discovery_service.scan_code_discoveries(
            session, user, project_id, command, locale=locale, request=request
        ),
    )


@router.post("/projects/{project_id}/plan/code-discoveries/{suggestion_id}/adopt")
def adopt_code_discovery(
    project_id: UUID,
    suggestion_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    command: AdoptCodeDiscoveryRequest | None = None,
    key: OptionalIdempotencyKey = None,
    locale: str | None = Query(default=None, max_length=16),
):
    payload = command.model_dump(mode="json") if command is not None else {}
    if locale and not payload.get("locale"):
        payload["locale"] = locale
    return _write_optional_idempotency(
        session,
        request,
        user,
        key,
        f"plan.code_discovery.adopt:{suggestion_id}",
        payload,
        lambda: code_discovery_service.adopt_code_discovery(
            session, user, project_id, suggestion_id, command, locale=locale, request=request
        ),
    )


@router.post("/projects/{project_id}/plan/code-discoveries/{suggestion_id}/approve")
def approve_code_discovery(
    project_id: UUID,
    suggestion_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    command: ApproveCodeDiscoveryRequest | None = None,
    key: OptionalIdempotencyKey = None,
    locale: str | None = Query(default=None, max_length=16),
):
    payload = command.model_dump(mode="json") if command is not None else {}
    if locale and not payload.get("locale"):
        payload["locale"] = locale
    return _write_optional_idempotency(
        session,
        request,
        user,
        key,
        f"plan.code_discovery.approve:{suggestion_id}",
        payload,
        lambda: code_discovery_service.approve_code_discovery(
            session, user, project_id, suggestion_id, command, locale=locale, request=request
        ),
    )


@router.post("/projects/{project_id}/plan/code-discoveries/{suggestion_id}/dismiss")
def dismiss_code_discovery(
    project_id: UUID,
    suggestion_id: UUID,
    request: Request,
    session: Database,
    user: CurrentUser,
    command: DismissCodeDiscoveryRequest | None = None,
    key: OptionalIdempotencyKey = None,
):
    payload = command.model_dump(mode="json") if command is not None else {}
    return _write_optional_idempotency(
        session,
        request,
        user,
        key,
        f"plan.code_discovery.dismiss:{suggestion_id}",
        payload,
        lambda: code_discovery_service.dismiss_code_discovery(
            session, user, project_id, suggestion_id, command, request=request
        ),
    )
