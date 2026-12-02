"""C task execution permissions derived from canonical, current relationships.

The A authentication dependency remains the identity boundary. These helpers never
read a role or actor ID from request JSON. Admin status alone confers no project access.
"""

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.db.models import (
    BaselineConfirmation,
    BaselineVersion,
    Course,
    CourseStaff,
    PlanConfirmation,
    PlanVersion,
    Project,
    ProjectGroup,
    ProjectMember,
    User,
)
from app.modules.a.access_grants import has_read_grant
from app.modules.c.school_email import has_verified_school_email


@dataclass(frozen=True)
class ExecutionPermissions:
    member: bool = False
    responsible: bool = False
    leader: bool = False
    staff: bool = False
    email_verified: bool = False
    temporary_read: bool = False

    @property
    def can_read(self) -> bool:
        return self.member or self.staff or self.temporary_read

    @property
    def can_start(self) -> bool:
        return self.member and self.responsible and self.email_verified

    @property
    def can_update_progress(self) -> bool:
        return self.member and (self.responsible or self.leader) and self.email_verified


@dataclass(frozen=True)
class ProjectAccess:
    project: Project
    course: Course | None
    member: bool
    leader: bool
    teacher: bool
    staff: bool
    latest_plan: PlanVersion | None = None
    has_frozen_plan: bool = False
    user_confirmed_planning: bool = False


def get_project_access(
    session: Session,
    user: User,
    project_id: UUID,
    *,
    lock: bool = False,
    allow_readonly: bool = False,
    resource_type: Literal["project", "task", "evidence"] = "project",
    resource_id: UUID | None = None,
) -> ProjectAccess:
    """Load actual relationships for C execution and evidence operations.

    lock=True serializes C writers on the project and protects membership/course
    facts with row locks until the caller commits. Teachers/TA may read their own
    course; platform administrator status grants no access to project content.
    """
    if user.status != "active":
        raise ApiError(403, "ACCOUNT_INACTIVE", "The account is not active.")
    if lock:
        require_verified_email(has_verified_school_email(session, user, lock=True))

    def one(statement, *, project_lock: bool = False):
        if lock:
            statement = statement.with_for_update(read=not project_lock)
        return session.scalar(statement.execution_options(populate_existing=True))

    project = one(select(Project).where(Project.id == project_id), project_lock=True)
    if project is None:
        raise ApiError(404, "PROJECT_NOT_FOUND", "Project not found.")
    course = (
        one(select(Course).where(Course.id == project.course_id)) if project.course_id else None
    )
    if project.course_id and course is None:
        raise ApiError(409, "INVALID_PROJECT_CONTEXT", "Project course does not exist.")
    membership = one(
        select(ProjectMember).where(
            ProjectMember.project_id == project.id,
            ProjectMember.user_id == user.id,
            ProjectMember.left_at.is_(None),
        )
    )
    staff_record = (
        one(
            select(CourseStaff).where(
                CourseStaff.course_id == course.id,
                CourseStaff.user_id == user.id,
                CourseStaff.left_at.is_(None),
            )
        )
        if course
        else None
    )
    member = membership is not None and (user.global_role == "student" or project.course_id is None)
    teacher = (
        user.global_role == "teacher"
        and course is not None
        and (
            course.owner_id == user.id
            or (staff_record is not None and staff_record.role == "teacher")
        )
    )
    staff = teacher or (user.global_role in {"teacher", "ta"} and staff_record is not None)
    if not (member or staff) and (
        lock or not has_read_grant(session, user.id, project_id, resource_type, resource_id)
    ):
        raise ApiError(403, "PROJECT_ACCESS_DENIED", "Project access is denied.")
    group = (
        one(select(ProjectGroup).where(ProjectGroup.id == project.group_id))
        if project.group_id
        else None
    )
    if project.group_id and (group is None or group.course_id != project.course_id):
        raise ApiError(409, "INVALID_PROJECT_CONTEXT", "Project group is inconsistent.")
    leader = member and (group.leader_id == user.id if group else membership.role == "leader")
    if lock and not allow_readonly:
        if course is not None and course.status == "ended":
            raise ApiError(403, "COURSE_READ_ONLY", "The course has ended.")
        if project.lifecycle != "active":
            raise ApiError(403, "PROJECT_READ_ONLY", "This project is read-only.")
    latest_plan = one(
        select(PlanVersion)
        .where(PlanVersion.project_id == project.id)
        .order_by(PlanVersion.version_no.desc())
        .limit(1)
    )
    has_frozen_plan = bool(latest_plan is not None and latest_plan.status == "frozen") or (
        session.scalar(
            select(PlanVersion.id)
            .where(PlanVersion.project_id == project.id, PlanVersion.status == "frozen")
            .limit(1)
        )
        is not None
    )
    user_confirmed_planning = False
    if project.setup_status == "pending_confirmation":
        user_confirmed_planning = _user_confirmed_pending_planning(
            session, project.id, user.id, latest_plan
        )
    return ProjectAccess(
        project,
        course,
        member,
        leader,
        teacher,
        staff,
        latest_plan,
        has_frozen_plan,
        user_confirmed_planning,
    )


def _user_confirmed_pending_planning(
    session: Session,
    project_id: UUID,
    user_id: UUID,
    latest_plan: PlanVersion | None = None,
) -> bool:
    """Return True if the user confirmed their own baseline or plan allocation while pending."""
    if latest_plan is None:
        latest_plan = session.scalar(
            select(PlanVersion)
            .where(PlanVersion.project_id == project_id)
            .order_by(PlanVersion.version_no.desc())
            .limit(1)
        )
    if latest_plan is not None:
        plan_conf = session.scalar(
            select(PlanConfirmation.status).where(
                PlanConfirmation.plan_version_id == latest_plan.id,
                PlanConfirmation.user_id == user_id,
            )
        )
        if plan_conf == "confirmed":
            return True
    latest_baseline = session.scalar(
        select(BaselineVersion)
        .where(BaselineVersion.project_id == project_id, BaselineVersion.status != "archived")
        .order_by(BaselineVersion.version_no.desc())
        .limit(1)
    )
    if latest_baseline is not None:
        base_conf = session.scalar(
            select(BaselineConfirmation.status).where(
                BaselineConfirmation.baseline_version_id == latest_baseline.id,
                BaselineConfirmation.user_id == user_id,
            )
        )
        if base_conf == "confirmed":
            return True
    return False


def _task_in_snapshot(plan: PlanVersion | None, task_id: UUID) -> bool:
    if plan is None or not isinstance(plan.snapshot_json, dict):
        return False
    entries = plan.snapshot_json.get("tasks")
    if not isinstance(entries, list):
        return False
    return any(
        (entry.get("id") if isinstance(entry, dict) else entry) == str(task_id) for entry in entries
    )


def task_in_frozen_plan(plan: PlanVersion | None, task_id: UUID) -> bool:
    if plan is None or plan.status != "frozen":
        return False
    return _task_in_snapshot(plan, task_id)


def require_task_plan(
    plan: PlanVersion | None, task_id: UUID, *, allow_confirmed_pending: bool = False
) -> None:
    if plan is not None and plan.status == "frozen":
        if not task_in_frozen_plan(plan, task_id):
            raise ApiError(
                409, "TASK_NOT_IN_PLAN", "This task is not in the confirmed plan snapshot."
            )
        return
    if (
        allow_confirmed_pending
        and plan is not None
        and plan.status == "draft"
        and isinstance(plan.snapshot_json, dict)
        and plan.snapshot_json.get("submitted_for_confirmation")
    ):
        if not _task_in_snapshot(plan, task_id):
            raise ApiError(
                409, "TASK_NOT_IN_PLAN", "This task is not in the confirmed plan snapshot."
            )
        return
    raise ApiError(409, "PLAN_NOT_FROZEN", "Confirm and freeze the latest task plan first.")


def execution_permissions(
    user: User,
    *,
    active_member: bool,
    responsible: bool,
    project_leader: bool,
    course_teacher: bool,
    active_course_staff: bool,
    email_verified: bool,
    temporary_read: bool = False,
    personal_project: bool = False,
) -> ExecutionPermissions:
    if user.status != "active":
        raise ApiError(403, "ACCOUNT_INACTIVE", "The account is not active.")
    member = active_member and (user.global_role == "student" or personal_project)
    return ExecutionPermissions(
        member=member,
        responsible=member and responsible,
        leader=member and project_leader,
        staff=(user.global_role == "teacher" and course_teacher)
        or (user.global_role in {"teacher", "ta"} and active_course_staff),
        email_verified=email_verified,
        temporary_read=temporary_read,
    )


def require_read(permissions: ExecutionPermissions) -> None:
    if not permissions.can_read:
        raise ApiError(403, "PROJECT_ACCESS_DENIED", "Project access is denied.")


def require_verified_email(verified: bool) -> None:
    if not verified:
        raise ApiError(403, "EMAIL_NOT_VERIFIED", "Verify your email before making changes.")


def require_execution_write(
    project: Project,
    course: Course | None,
    *,
    session: Session | None = None,
    user_id: UUID | None = None,
    latest_plan: PlanVersion | None = None,
    has_frozen_plan: bool = False,
    user_confirmed: bool = False,
) -> None:
    if project.lifecycle != "active":
        raise ApiError(403, "PROJECT_READ_ONLY", "This project is read-only.")
    if course is not None and course.status != "active":
        raise ApiError(403, "COURSE_READ_ONLY", "The course is not active.")
    if project.setup_status == "frozen":
        return
    if has_frozen_plan or (latest_plan is not None and latest_plan.status == "frozen"):
        return
    if session is not None:
        frozen_plan = session.scalar(
            select(PlanVersion.id)
            .where(PlanVersion.project_id == project.id, PlanVersion.status == "frozen")
            .limit(1)
        )
        if frozen_plan is not None:
            return
    if project.setup_status == "pending_confirmation":
        if user_confirmed:
            return
        if session is not None and user_id is not None:
            if _user_confirmed_pending_planning(session, project.id, user_id, latest_plan):
                return
    raise ApiError(409, "PROJECT_NOT_READY", "The project baseline is not frozen.")
