"""A audit/usage contracts: direct relational reads with strict metadata projection."""

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol, get_args
from uuid import UUID, uuid4

from fastapi import Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.db.session import get_session
from app.modules.a.ai.usage import list_ai_usage
from app.modules.a.models import AuditEvent
from app.modules.c.governance_common import utc
from app.modules.c.governance_read_schemas import (
    AuditActorRole,
    AuditFilters,
    AuditRecord,
    UsageFilters,
    UsageSample,
)
from app.modules.c.shared_audit import project_reason, snapshot_fields

_AUDIT_ACTOR_ROLES = frozenset(get_args(AuditActorRole))


@dataclass(frozen=True)
class AuditPage:
    items: tuple[AuditRecord, ...]
    total: int


@dataclass(frozen=True)
class UsagePage:
    items: tuple[UsageSample, ...]
    total: int
    snapshot_id: str


class GovernanceReadPort(Protocol):
    def audit_page(self, *, actor_id: UUID, filters: AuditFilters) -> AuditPage:
        """Admin metadata; all actor/role/target/time filters before count/paging.

        actor_role is the role at event time, never a guessed current user role.
        Return the exact filtered total, newest timestamp then ID order.
        """
        ...

    def audit_detail(self, *, actor_id: UUID, record_id: UUID) -> AuditRecord: ...

    def usage_page(
        self,
        *,
        actor_id: UUID,
        filters: UsageFilters,
        since: datetime,
        until: datetime,
        page: int,
        page_size: int,
        snapshot_id: str | None,
    ) -> UsagePage:
        """Stable complete snapshot filtered before paging, [since, until).

        The first page creates a snapshot ID; subsequent pages must replay that
        snapshot and its unchanged total. No missing rows, duplicated IDs or
        partial upstream success. Unreported fees remain unknown.
        """
        ...


class UnavailableGovernanceReadPort:
    def audit_page(self, **_) -> AuditPage:
        raise ApiError(503, "AUDIT_SOURCE_UNAVAILABLE", "A audit query service is not connected.")

    def audit_detail(self, **_) -> AuditRecord:
        raise ApiError(503, "AUDIT_SOURCE_UNAVAILABLE", "A audit query service is not connected.")

    def usage_page(self, **_) -> UsagePage:
        raise ApiError(503, "USAGE_SOURCE_UNAVAILABLE", "A timestamped AI usage is not connected.")


def _to_audit_record(event: AuditEvent) -> AuditRecord:
    before, before_redacted = snapshot_fields(event.before_json)
    after, after_redacted = snapshot_fields(event.after_json)
    actor_role = event.actor_role if event.actor_role in _AUDIT_ACTOR_ROLES else None
    target_id = (
        event.target_id.strip()
        if isinstance(event.target_id, str) and event.target_id.strip()
        else None
    )
    return AuditRecord(
        id=event.id,
        actor_id=event.actor_id,
        actor_role=actor_role,
        action=event.action,
        occurred_at=utc(event.occurred_at),
        target_type=event.target_type,
        target_id=target_id,
        result=event.result,
        reason=project_reason(event.reason),
        before=before or {},
        after=after or {},
        metadata_redacted=before_redacted or after_redacted,
    )


class DatabaseGovernanceReadPort(UnavailableGovernanceReadPort):
    """Read A's immutable audit and AI usage rows directly from PostgreSQL/SQLAlchemy."""

    def __init__(self, session: Session):
        self.session = session
        self.rows: tuple[UsageSample, ...] = ()
        self.snapshot_id = str(uuid4())

    def audit_page(self, *, actor_id: UUID, filters: AuditFilters) -> AuditPage:
        conditions = []
        if filters.actor_id is not None:
            conditions.append(AuditEvent.actor_id == filters.actor_id)
        if filters.actor_role is not None:
            conditions.append(AuditEvent.actor_role == filters.actor_role)
        if filters.target_type is not None:
            conditions.append(AuditEvent.target_type == filters.target_type)
        if filters.target_id is not None:
            conditions.append(AuditEvent.target_id == filters.target_id)
        if filters.action is not None:
            conditions.append(AuditEvent.action == filters.action)
        if filters.result is not None:
            conditions.append(AuditEvent.result == filters.result)
        if filters.since is not None:
            conditions.append(AuditEvent.occurred_at >= utc(filters.since))
        if filters.until is not None:
            conditions.append(AuditEvent.occurred_at <= utc(filters.until))

        offset = (filters.page - 1) * filters.page_size
        statement = (
            select(AuditEvent, func.count().over().label("_total"))
            .where(*conditions)
            .order_by(AuditEvent.occurred_at.desc(), AuditEvent.id.asc())
            .offset(offset)
            .limit(filters.page_size)
        )
        results = self.session.execute(statement).all()
        if results:
            total = int(results[0][1])
            items = tuple(_to_audit_record(row) for row, _ in results)
            return AuditPage(items=items, total=total)
        if filters.page == 1:
            return AuditPage(items=(), total=0)
        total = int(
            self.session.scalar(select(func.count()).select_from(AuditEvent).where(*conditions))
            or 0
        )
        return AuditPage(items=(), total=total)

    def audit_detail(self, *, actor_id: UUID, record_id: UUID) -> AuditRecord:
        row = self.session.scalar(select(AuditEvent).where(AuditEvent.id == record_id))
        if row is None:
            raise ApiError(404, "AUDIT_LOG_NOT_FOUND", "Audit log record not found.")
        return _to_audit_record(row)

    def usage_page(self, *, actor_id, filters, since, until, page, page_size, snapshot_id):
        if page == 1 and snapshot_id is None:
            rows = []
            seen = set()
            source_page, total = 1, None
            while True:
                source = list_ai_usage(
                    self.session,
                    user_id=filters.user_id,
                    feature=filters.feature,
                    since=since,
                    until=until,
                    page=source_page,
                    page_size=100,
                )
                if source.total > 10000:
                    raise ApiError(503, "USAGE_WINDOW_TOO_LARGE", "Narrow the usage window.")
                if total is None:
                    total = source.total
                if total != source.total or len(source.items) != min(100, total - len(seen)):
                    raise ApiError(
                        503, "USAGE_PAGE_INVALID", "The usage snapshot changed; refresh."
                    )
                for row in source.items:
                    if row.id in seen:
                        raise ApiError(
                            503, "USAGE_PAGE_INVALID", "The usage snapshot changed; refresh."
                        )
                    seen.add(row.id)
                    if not filters.model or row.model == filters.model:
                        rows.append(
                            UsageSample(
                                id=row.id,
                                user_id=row.user_id,
                                occurred_at=utc(row.occurred_at),
                                feature=row.feature,
                                model=row.model,
                                success=row.success,
                                input_tokens=row.input_tokens,
                                output_tokens=row.output_tokens,
                                cost=row.cost,
                                currency=row.currency,
                            )
                        )
                if len(seen) == total:
                    break
                source_page += 1
            self.rows = tuple(rows)
        elif snapshot_id != self.snapshot_id:
            raise ApiError(503, "USAGE_PAGE_INVALID", "The usage snapshot changed; refresh.")
        offset = (page - 1) * page_size
        return UsagePage(self.rows[offset : offset + page_size], len(self.rows), self.snapshot_id)


DatabaseUsagePort = DatabaseGovernanceReadPort


def get_governance_read_port(session: Session = Depends(get_session)) -> GovernanceReadPort:
    return DatabaseGovernanceReadPort(session)
