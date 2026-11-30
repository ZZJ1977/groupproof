"""B-8 HTTP routes (mounted under /api/v1): pages 18–19 milestones."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse

from app.modules.b import milestones_service as service
from app.modules.b.common import (
    ERROR_RESPONSES,
    CurrentUser,
    Database,
    IdempotencyKey,
    envelope,
    private_response,
    run_command,
)
from app.modules.b.milestones_schemas import (
    AddDeliverable,
    CheckDeliverable,
    CompleteMilestone,
    CreateMilestone,
    Reschedule,
    UpdateMilestone,
)
from app.modules.b.ports import VerificationPort, get_verification_port

Verification = Annotated[VerificationPort, Depends(get_verification_port)]
OptionalIdempotencyKey = Annotated[
    str | None, Header(alias="Idempotency-Key", min_length=1, max_length=128)
]

router = APIRouter(
    tags=["b-milestones"], dependencies=[Depends(private_response)], responses=ERROR_RESPONSES
)
BASE = "/projects/{project_id}/milestones"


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


def _write_optional_idempotency(
    session, request, user, key: str | None, operation: str, payload: dict, execute, status_code=200
):
    if key:
        return _write(session, request, user, key, operation, payload, execute, status_code)
    try:
        data = execute()
        session.commit()
    except Exception:
        session.rollback()
        raise
    return JSONResponse(envelope(data, request), status_code=status_code)


@router.get(BASE)
def milestones(project_id: UUID, request: Request, session: Database, user: CurrentUser):
    return envelope(service.list_milestones(session, user, project_id), request)


@router.post(BASE, status_code=201)
def create_milestone(
    project_id: UUID,
    command: CreateMilestone,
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
        f"milestone.create:{project_id}",
        command.model_dump(mode="json"),
        lambda: service.create_milestone(session, user, project_id, command, request),
        status_code=201,
    )


@router.get(BASE + "/{milestone_id}")
def milestone(
    project_id: UUID, milestone_id: UUID, request: Request, session: Database, user: CurrentUser
):
    return envelope(service.milestone_detail(session, user, project_id, milestone_id), request)


@router.patch(BASE + "/{milestone_id}")
def update_milestone(
    project_id: UUID,
    milestone_id: UUID,
    command: UpdateMilestone,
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
        f"milestone.update:{milestone_id}",
        command.model_dump(mode="json"),
        lambda: service.update_milestone(session, user, project_id, milestone_id, command, request),
    )


@router.delete(BASE + "/{milestone_id}")
def delete_milestone(
    project_id: UUID,
    milestone_id: UUID,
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
        f"milestone.delete:{milestone_id}",
        {},
        lambda: service.delete_milestone(session, user, project_id, milestone_id, request),
    )


@router.post(BASE + "/{milestone_id}/deliverables", status_code=201)
def add_deliverable(
    project_id: UUID,
    milestone_id: UUID,
    command: AddDeliverable,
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
        f"milestone.deliverable.add:{milestone_id}",
        command.model_dump(mode="json"),
        lambda: service.add_deliverable(session, user, project_id, milestone_id, command, request),
        201,
    )


@router.post(BASE + "/{milestone_id}/deliverables/{deliverable_id}/check")
def check_deliverable(
    project_id: UUID,
    milestone_id: UUID,
    deliverable_id: UUID,
    command: CheckDeliverable,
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
        f"milestone.deliverable.check:{deliverable_id}",
        command.model_dump(mode="json"),
        lambda: service.check_deliverable(
            session, user, project_id, milestone_id, deliverable_id, command, request
        ),
    )


@router.post(BASE + "/{milestone_id}/complete")
def complete(
    project_id: UUID,
    milestone_id: UUID,
    command: CompleteMilestone,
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
        f"milestone.complete:{milestone_id}",
        command.model_dump(mode="json"),
        lambda: service.complete(
            session, user, project_id, milestone_id, command, verification, request
        ),
    )


@router.post(BASE + "/{milestone_id}/reschedule")
def reschedule(
    project_id: UUID,
    milestone_id: UUID,
    command: Reschedule,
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
        f"milestone.reschedule:{milestone_id}",
        command.model_dump(mode="json"),
        lambda: service.reschedule(session, user, project_id, milestone_id, command, request),
    )
