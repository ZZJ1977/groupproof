"""Teacher class management, student roster, team plaza, and milestone-backed progress."""

from __future__ import annotations

import csv
import io
import re
import secrets
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.auth.models import SchoolEmailBinding, VerifiedGithubIdentity
from app.db.models import (
    Course,
    CourseMember,
    CourseStaff,
    GroupMember,
    Project,
    ProjectGroup,
    Task,
    TaskAssignee,
    User,
)
from app.modules.a import ai, permissions
from app.modules.a.audit import record_audit
from app.modules.a.github_activity import (
    _is_excluded_bot_author,
    _load_project_member_directory,
    _row_actor_account_id,
)
from app.modules.a.inbox import notify
from app.modules.a.models import (
    ActivitySummary,
    AuditEvent,
    FeishuChatLink,
    GithubActivity,
)
from app.modules.b import groups_service, membership_service
from app.modules.b.common import now, require_reason, require_version
from app.modules.b.courses_service import join_mode, whitelist_enabled
from app.modules.b.milestones_schemas import MilestoneDTO
from app.modules.b.milestones_service import milestone_briefs
from app.modules.b.models import (
    BAnnouncementRead,
    BCourseAnnouncement,
    BCourseAppeal,
    BCourseAppealDecision,
    BCourseFileFolder,
    BCourseJoinPolicy,
    BCourseJoinRequest,
    BCourseMaterialItem,
    BCourseMaterialVersion,
    BCourseProjectTemplate,
    BCourseRuleVersion,
    BCourseWhitelistEntry,
)
from app.modules.b.teacher_classes_schemas import (
    ArchiveClass,
    Assign,
    AssignResultDTO,
    ClassDetailDTO,
    ClassSettingsDTO,
    ClassTab,
    CodeSummaryDTO,
    CreateClass,
    DeleteClassResultDTO,
    DeleteGroupResultDTO,
    DeleteWhitelistEntryResultDTO,
    EndClass,
    FeishuSummaryDTO,
    GroupImportErrorDTO,
    GroupImportRequest,
    GroupImportResultDTO,
    GroupImportSkipDTO,
    GroupImportSummaryDTO,
    GroupProgressDTO,
    GroupRefDTO,
    ImportedGroupSummaryDTO,
    ImportedStudentAssignmentDTO,
    MilestoneRefDTO,
    PlazaDTO,
    PlazaGroupDTO,
    PlazaMemberDTO,
    ProjectRefDTO,
    RemoveStudent,
    ReopenClass,
    RiskLevel,
    RosterDTO,
    RosterFilter,
    RosterStudentDTO,
    RotateInvite,
    SendClassNotificationRequest,
    SendClassNotificationResultDTO,
    SentClassNotificationItemDTO,
    SentClassNotificationsDTO,
    SetLeader,
    TaskStatusCountsDTO,
    TeacherClassPageDTO,
    TeacherClassSummaryDTO,
    TeacherCreateGroup,
    TeacherGroupAnalyticsDTO,
    TeacherGroupDetailDTO,
    TeacherGroupMemberDTO,
    TeacherGroupReportPreviewDTO,
    TeacherMemberAnalyticsDTO,
    TeacherReportReviewDTO,
    TeacherReportSectionDTO,
    UpdateSettings,
    WhitelistEntryDTO,
    WhitelistEntryInput,
    WhitelistImportRequest,
    WhitelistImportResultDTO,
    WhitelistResponseDTO,
    WhitelistSettingsRequest,
)
from app.modules.b.teacher_permissions import (
    has_staff_permission,
    require_course_owner,
    require_staff_permission,
)
from app.modules.c.governance_course_service import course_data, require_teacher, reserve_code
from app.modules.c.governance_models import (
    CourseCodeRegistry,
    CourseInvite,
    CourseLifecycleDecision,
)

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _initial(user: User) -> str:
    for text in (user.name, user.email):
        if text and text.strip():
            return text.strip()[0].upper()
    return "?"


def _course(session: Session, course_id: UUID, *, lock: bool = False) -> Course:
    query = select(Course).where(Course.id == course_id)
    if lock:
        query = query.with_for_update()
    course = session.scalar(query.execution_options(populate_existing=True))
    if course is None:
        raise ApiError(404, "COURSE_NOT_FOUND", "班级不存在。")
    return course


def _require_active_course(course: Course) -> None:
    if course.status != "active":
        raise ApiError(409, "COURSE_NOT_ACTIVE", "班级已结束或未生效，不能执行此操作。")


def _auto_course_code(session: Session) -> str:
    for _ in range(10):
        candidate = "CLS-" + "".join(secrets.choice(CODE_ALPHABET) for _ in range(6))
        key = candidate.lower()
        exists = session.scalar(
            select(Course.id).where(func.lower(func.trim(Course.code)) == key).limit(1)
        )
        claimed = session.get(CourseCodeRegistry, key)
        if exists is None and claimed is None:
            return candidate
    raise ApiError(409, "COURSE_CODE_CONFLICT", "自动生成课程编号冲突，请重试或手动填写。")


def _class_counts(
    session: Session, course_ids: list[UUID]
) -> tuple[dict[UUID, int], dict[UUID, int], dict[UUID, int], dict[UUID, int]]:
    if not course_ids:
        return {}, {}, {}, {}
    students = dict(
        session.execute(
            select(CourseMember.course_id, func.count())
            .join(User, User.id == CourseMember.user_id)
            .where(
                CourseMember.course_id.in_(course_ids),
                CourseMember.left_at.is_(None),
                CourseMember.role == "student",
                CourseMember.status == "active",
                User.status == "active",
            )
            .group_by(CourseMember.course_id)
        ).all()
    )
    groups = dict(
        session.execute(
            select(ProjectGroup.course_id, func.count())
            .where(ProjectGroup.course_id.in_(course_ids))
            .group_by(ProjectGroup.course_id)
        ).all()
    )
    grouped = dict(
        session.execute(
            select(ProjectGroup.course_id, func.count(func.distinct(GroupMember.user_id)))
            .join(GroupMember, GroupMember.group_id == ProjectGroup.id)
            .join(
                CourseMember,
                (CourseMember.course_id == ProjectGroup.course_id)
                & (CourseMember.user_id == GroupMember.user_id),
            )
            .join(User, User.id == GroupMember.user_id)
            .where(
                ProjectGroup.course_id.in_(course_ids),
                GroupMember.left_at.is_(None),
                CourseMember.left_at.is_(None),
                CourseMember.role == "student",
                CourseMember.status == "active",
                User.status == "active",
            )
            .group_by(ProjectGroup.course_id)
        ).all()
    )
    pending = dict(
        session.execute(
            select(BCourseJoinRequest.course_id, func.count())
            .where(
                BCourseJoinRequest.course_id.in_(course_ids),
                BCourseJoinRequest.status == "pending",
            )
            .group_by(BCourseJoinRequest.course_id)
        ).all()
    )
    return students, groups, grouped, pending


def _summary_dto(
    course: Course,
    student_count: int,
    group_count: int,
    grouped_count: int,
    pending_count: int,
) -> TeacherClassSummaryDTO:
    return TeacherClassSummaryDTO(
        id=course.id,
        code=course.code,
        name=course.name,
        semester=course.semester,
        college=course.college,
        status=course.status,
        student_count=student_count,
        group_count=group_count,
        ungrouped_count=max(0, student_count - grouped_count),
        pending_join_count=pending_count,
        href=f"/teacher/courses/{course.id}",
    )


def _resolve_active_users_for_entries(
    session: Session,
    entries: list[tuple[str | None, str | None, str | None]],
) -> tuple[dict[str, UUID], dict[str, UUID]]:
    """Batch-resolve active User IDs by student_id, User.email, or verified school email."""
    stu_keys = sorted({stu.lower() for _, stu, _ in entries if stu})
    email_keys = sorted({em.lower() for _, _, em in entries if em})
    user_by_stu: dict[str, UUID] = {}
    user_by_email: dict[str, UUID] = {}

    if stu_keys:
        for uid, sid in session.execute(
            select(User.id, User.student_id).where(
                User.status == "active",
                User.student_id.is_not(None),
                func.lower(func.trim(User.student_id)).in_(stu_keys),
            )
        ):
            if sid and sid.strip():
                user_by_stu.setdefault(sid.strip().lower(), uid)

    if email_keys:
        for uid, em in session.execute(
            select(User.id, User.email).where(
                User.status == "active",
                User.email.is_not(None),
                func.lower(func.trim(User.email)).in_(email_keys),
            )
        ):
            if em and em.strip():
                user_by_email.setdefault(em.strip().lower(), uid)
        for uid, se, se_norm in session.execute(
            select(
                SchoolEmailBinding.user_id,
                SchoolEmailBinding.school_email,
                SchoolEmailBinding.school_email_normalized,
            )
            .join(User, User.id == SchoolEmailBinding.user_id)
            .where(
                User.status == "active",
                SchoolEmailBinding.verified_at.is_not(None),
                or_(
                    func.lower(func.trim(SchoolEmailBinding.school_email)).in_(email_keys),
                    func.lower(func.trim(SchoolEmailBinding.school_email_normalized)).in_(
                        email_keys
                    ),
                ),
            )
        ):
            for candidate in (se, se_norm):
                if candidate and candidate.strip():
                    user_by_email.setdefault(candidate.strip().lower(), uid)

    return user_by_stu, user_by_email


def _insert_whitelist_entries(
    session: Session,
    course_id: UUID,
    actor: User,
    entries: list[WhitelistEntryInput],
) -> tuple[int, int]:
    """Deduplicate and insert whitelist entries, linking matching active users."""
    existing = list(
        session.scalars(
            select(BCourseWhitelistEntry).where(BCourseWhitelistEntry.course_id == course_id)
        )
    )
    seen_stu = {
        e.student_number.strip().lower()
        for e in existing
        if e.student_number and e.student_number.strip()
    }
    seen_email = {e.email.strip().lower() for e in existing if e.email and e.email.strip()}

    staged: list[tuple[str | None, str | None, str | None]] = []
    skipped = 0
    for item in entries:
        name = (item.name or "").strip() or None
        stu_num = (item.student_number or "").strip() or None
        email = (item.email or "").strip().lower() or None
        stu_key = stu_num.lower() if stu_num else None
        email_key = email.lower() if email else None
        if (stu_key and stu_key in seen_stu) or (email_key and email_key in seen_email):
            skipped += 1
            continue
        if stu_key:
            seen_stu.add(stu_key)
        if email_key:
            seen_email.add(email_key)
        staged.append((name, stu_num, email))

    if not staged:
        return 0, skipped

    user_by_stu, user_by_email = _resolve_active_users_for_entries(session, staged)
    for name, stu_num, email in staged:
        matched_uid = (user_by_stu.get(stu_num.lower()) if stu_num else None) or (
            user_by_email.get(email.lower()) if email else None
        )
        session.add(
            BCourseWhitelistEntry(
                course_id=course_id,
                name=name,
                student_number=stu_num,
                email=email,
                user_id=matched_uid,
                created_by=actor.id,
            )
        )
    session.flush()
    return len(staged), skipped


def _active_course_students(session: Session, course_id: UUID) -> list[tuple[CourseMember, User]]:
    return list(
        session.execute(
            select(CourseMember, User)
            .join(User, User.id == CourseMember.user_id)
            .where(
                CourseMember.course_id == course_id,
                CourseMember.left_at.is_(None),
                CourseMember.role == "student",
                CourseMember.status == "active",
                User.status == "active",
            )
        ).all()
    )


def _whitelist_entry_dtos(
    session: Session,
    course_id: UUID,
    *,
    student_rows: list[tuple[CourseMember, User]] | None = None,
) -> list[WhitelistEntryDTO]:
    if student_rows is None:
        student_rows = _active_course_students(session, course_id)

    joined_user_ids = {stu.id for _, stu in student_rows}
    joined_by_stu: dict[str, UUID] = {}
    joined_by_email: dict[str, UUID] = {}
    for _, stu in student_rows:
        if stu.student_id and stu.student_id.strip():
            joined_by_stu.setdefault(stu.student_id.strip().lower(), stu.id)
        if stu.email and stu.email.strip():
            joined_by_email.setdefault(stu.email.strip().lower(), stu.id)

    if joined_user_ids:
        for uid, se, se_norm in session.execute(
            select(
                SchoolEmailBinding.user_id,
                SchoolEmailBinding.school_email,
                SchoolEmailBinding.school_email_normalized,
            ).where(
                SchoolEmailBinding.user_id.in_(joined_user_ids),
                SchoolEmailBinding.verified_at.is_not(None),
            )
        ):
            for candidate in (se, se_norm):
                if candidate and candidate.strip():
                    joined_by_email.setdefault(candidate.strip().lower(), uid)

    rows = list(
        session.scalars(
            select(BCourseWhitelistEntry)
            .where(BCourseWhitelistEntry.course_id == course_id)
            .order_by(BCourseWhitelistEntry.created_at.asc(), BCourseWhitelistEntry.id.asc())
        )
    )
    dtos: list[WhitelistEntryDTO] = []
    for entry in rows:
        matched_uid: UUID | None = None
        if entry.user_id is not None and entry.user_id in joined_user_ids:
            matched_uid = entry.user_id
        else:
            stu_key = (entry.student_number or "").strip().lower() or None
            email_key = (entry.email or "").strip().lower() or None
            if stu_key and stu_key in joined_by_stu:
                matched_uid = joined_by_stu[stu_key]
            elif email_key and email_key in joined_by_email:
                matched_uid = joined_by_email[email_key]

        is_joined = matched_uid is not None
        effective_uid = entry.user_id if entry.user_id is not None else matched_uid
        if matched_uid is not None and entry.user_id is None:
            entry.user_id = matched_uid

        dtos.append(
            WhitelistEntryDTO(
                id=entry.id,
                course_id=entry.course_id,
                name=entry.name,
                student_number=entry.student_number,
                email=entry.email,
                user_id=effective_uid,
                joined=is_joined,
                created_at=entry.created_at,
            )
        )
    return dtos


def _set_whitelist_enabled(session: Session, course_id: UUID, user: User, enabled: bool) -> bool:
    """Set whitelist_enabled on BCourseJoinPolicy, returning the previous value."""
    policy = session.scalar(
        select(BCourseJoinPolicy)
        .where(BCourseJoinPolicy.course_id == course_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    ts = now()
    if policy is None:
        session.add(
            BCourseJoinPolicy(
                course_id=course_id,
                mode="direct",
                whitelist_enabled=enabled,
                lock_version=1,
                updated_by=user.id,
                updated_at=ts,
            )
        )
        return False
    previous = bool(policy.whitelist_enabled)
    policy.whitelist_enabled = enabled
    policy.updated_by = user.id
    policy.updated_at = ts
    policy.lock_version += 1
    return previous


def class_detail(session: Session, user: User, course: Course) -> ClassDetailDTO:
    students, groups, grouped, pending = _class_counts(session, [course.id])
    summary = _summary_dto(
        course,
        students.get(course.id, 0),
        groups.get(course.id, 0),
        grouped.get(course.id, 0),
        pending.get(course.id, 0),
    )
    invite = session.get(CourseInvite, course.id, populate_existing=True)
    active_code = invite.code if invite and invite.revoked_at is None else None
    policy = session.get(BCourseJoinPolicy, course.id, populate_existing=True)
    mode = policy.mode if policy else "direct"
    wl_enabled = bool(policy.whitelist_enabled) if policy else False
    wl_count = (
        session.scalar(
            select(func.count(BCourseWhitelistEntry.id)).where(
                BCourseWhitelistEntry.course_id == course.id
            )
        )
        or 0
    )
    return ClassDetailDTO(
        **summary.model_dump(),
        invite_code=active_code,
        join_url=f"/courses/join?code={active_code}" if active_code else None,
        join_mode="approval" if mode == "approval" else "direct",
        project_deadline=course.project_deadline,
        formation_deadline=course.formation_deadline,
        min_group_size=course.min_group_size,
        max_group_size=course.max_group_size,
        lock_version=course.lock_version,
        can_manage=permissions.is_course_teacher(session, user, course.id),
        whitelist_enabled=wl_enabled,
        whitelist_count=wl_count,
    )


def list_classes(
    session: Session, user: User, tab: ClassTab = "all", q: str | None = None
) -> TeacherClassPageDTO:
    permissions.require_active(user)
    if user.global_role not in {"teacher", "ta"}:
        raise ApiError(403, "FORBIDDEN", "只有教师或助教可以查看所教班级。")
    staff_courses = select(CourseStaff.course_id).where(
        CourseStaff.user_id == user.id, CourseStaff.left_at.is_(None)
    )
    scope = or_(Course.owner_id == user.id, Course.id.in_(staff_courses))
    counts = {"all": 0, "active": 0, "ended": 0}
    for status, total in session.execute(
        select(Course.status, func.count()).where(scope).group_by(Course.status)
    ):
        counts["all"] += total
        if status in counts:
            counts[status] += total
    query = select(Course).where(scope)
    if tab == "active":
        query = query.where(Course.status == "active", Course.archived_at.is_(None))
    elif tab != "all":
        query = query.where(Course.status == tab)
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.where(or_(Course.name.ilike(like), Course.code.ilike(like)))
    rows = list(
        session.scalars(query.order_by(Course.status.asc(), Course.created_at.desc(), Course.id))
    )
    cids = [c.id for c in rows]
    students, groups, grouped, pending = _class_counts(session, cids)
    return TeacherClassPageDTO(
        items=[
            _summary_dto(
                c,
                students.get(c.id, 0),
                groups.get(c.id, 0),
                grouped.get(c.id, 0),
                pending.get(c.id, 0),
            )
            for c in rows
        ],
        counts=counts,
    )


def create_class(
    session: Session, user: User, command: CreateClass, request=None
) -> ClassDetailDTO:
    permissions.require_active(user)
    if user.global_role != "teacher":
        raise ApiError(403, "FORBIDDEN", "只有教师可以创建班级。")
    require_teacher(session, user.id)
    if command.project_deadline <= now():
        raise ApiError(
            422,
            "COURSE_DEADLINE_INVALID",
            "项目截止时间必须晚于当前时间。",
            details={"field": "project_deadline"},
        )
    code = (
        command.code.strip()
        if command.code and command.code.strip()
        else _auto_course_code(session)
    )
    duplicate = session.scalar(
        select(Course.id).where(func.lower(func.trim(Course.code)) == code.lower()).limit(1)
    )
    if duplicate is not None:
        raise ApiError(409, "COURSE_CODE_CONFLICT", "该课程编号已存在。", details={"field": "code"})
    course = Course(
        id=uuid4(),
        owner_id=user.id,
        code=code,
        name=command.name.strip(),
        college=command.college.strip(),
        semester=command.semester.strip(),
        status="active",
        project_deadline=command.project_deadline,
        formation_deadline=command.formation_deadline,
        grouping_mode="free",
        min_group_size=command.min_group_size,
        max_group_size=command.max_group_size,
        lock_version=0,
    )
    session.add(course)
    session.flush()
    session.add(CourseStaff(course_id=course.id, user_id=user.id, role="teacher"))
    reserve_code(session, course.code, course.id)
    # Teacher-created classes start directly in active status with an invite code,
    # so only the initial 'create' lifecycle decision is recorded.
    session.add(
        CourseLifecycleDecision(
            course_id=course.id,
            actor_id=user.id,
            version_no=0,
            action="create",
            reason="教师创建班级",
            before_json={},
            after_json=course_data(course),
        )
    )
    session.add(
        CourseInvite(
            course_id=course.id,
            code=secrets.token_urlsafe(24),
            created_by=user.id,
        )
    )
    effective_whitelist_enabled = (
        command.whitelist_enabled
        if "whitelist_enabled" in command.model_fields_set
        else bool(command.whitelist_entries)
    )
    session.add(
        BCourseJoinPolicy(
            course_id=course.id,
            mode=command.join_mode,
            whitelist_enabled=effective_whitelist_enabled,
            lock_version=1,
            updated_by=user.id,
            updated_at=now(),
        )
    )
    added_whitelist = 0
    if command.whitelist_entries:
        added_whitelist, _ = _insert_whitelist_entries(
            session, course.id, user, command.whitelist_entries
        )
    record_audit(
        session,
        actor=user,
        action="class.created",
        target=("course", course.id),
        course_id=course.id,
        after={
            "code": course.code,
            "name": course.name,
            "join_mode": command.join_mode,
            "whitelist_enabled": effective_whitelist_enabled,
            "whitelist_added": added_whitelist,
        },
        request=request,
    )
    session.flush()
    return class_detail(session, user, course)


def get_class(session: Session, user: User, course_id: UUID) -> ClassDetailDTO:
    course = _course(session, course_id)
    permissions.require_course_staff(session, user, course_id)
    return class_detail(session, user, course)


def rotate_invite(
    session: Session, user: User, course_id: UUID, command: RotateInvite, request=None
) -> ClassDetailDTO:
    course = _course(session, course_id, lock=True)
    permissions.require_course_teacher(session, user, course_id)
    _require_active_course(course)
    require_version(course.lock_version, command.expected_version)
    invite = session.scalar(
        select(CourseInvite)
        .where(CourseInvite.course_id == course_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    new_code = secrets.token_urlsafe(24)
    if invite is None:
        session.add(CourseInvite(course_id=course_id, code=new_code, created_by=user.id))
    else:
        invite.code = new_code
        invite.revoked_at = None
        invite.created_by = user.id
        invite.created_at = now()
    course.lock_version += 1
    course.updated_at = now()
    session.flush()
    record_audit(
        session,
        actor=user,
        action="class.invite_rotated",
        target=("course", course_id),
        course_id=course_id,
        after={"lock_version": course.lock_version},
        request=request,
    )
    return class_detail(session, user, course)


def roster(
    session: Session,
    user: User,
    course_id: UUID,
    q: str | None = None,
    status: RosterFilter = "all",
) -> RosterDTO:
    _course(session, course_id)
    permissions.require_course_staff(session, user, course_id)
    student_rows = _active_course_students(session, course_id)
    group_rows = session.execute(
        select(GroupMember, ProjectGroup)
        .join(ProjectGroup, ProjectGroup.id == GroupMember.group_id)
        .where(ProjectGroup.course_id == course_id, GroupMember.left_at.is_(None))
    ).all()
    group_Ids = [g.id for _, g in group_rows]
    project_group_ids: set[UUID] = set()
    if group_Ids:
        project_group_ids = set(
            session.scalars(
                select(Project.group_id).where(
                    Project.group_id.in_(group_Ids), Project.archived_at.is_(None)
                )
            ).all()
        )
    by_user: dict[UUID, tuple[GroupMember, ProjectGroup]] = {
        gm.user_id: (gm, g) for gm, g in group_rows
    }
    all_items: list[RosterStudentDTO] = []
    for cm, stu in student_rows:
        pair = by_user.get(stu.id)
        grp = pair[1] if pair else None
        is_leader = bool(grp and (grp.leader_id == stu.id or (pair and pair[0].role == "leader")))
        all_items.append(
            RosterStudentDTO(
                id=stu.id,
                name=stu.name,
                student_number=stu.student_id,
                email=stu.email,
                initial=_initial(stu),
                joined_at=cm.joined_at,
                status="grouped" if grp else "ungrouped",
                group=GroupRefDTO(id=grp.id, name=grp.name) if grp else None,
                is_leader=is_leader,
                in_project_group=bool(grp and grp.id in project_group_ids),
            )
        )
    all_whitelist = _whitelist_entry_dtos(session, course_id, student_rows=student_rows)
    counts = {
        "all": len(all_items),
        "grouped": sum(1 for item in all_items if item.status == "grouped"),
        "ungrouped": sum(1 for item in all_items if item.status == "ungrouped"),
        "whitelist": len(all_whitelist),
    }
    filtered = all_items
    filtered_whitelist = all_whitelist
    if status != "all":
        filtered = [item for item in filtered if item.status == status]
    if q and q.strip():
        needle = q.strip().lower()
        filtered = [
            item
            for item in filtered
            if needle in (item.name or "").lower()
            or needle in (item.student_number or "").lower()
            or needle in (item.email or "").lower()
        ]
        filtered_whitelist = [
            entry
            for entry in filtered_whitelist
            if needle in (entry.name or "").lower()
            or needle in (entry.student_number or "").lower()
            or needle in (entry.email or "").lower()
        ]
    filtered.sort(
        key=lambda item: (
            0 if item.status == "ungrouped" else 1,
            (item.name or "").lower(),
            str(item.id),
        )
    )
    pending_count = (
        session.scalar(
            select(func.count())
            .select_from(BCourseJoinRequest)
            .where(
                BCourseJoinRequest.course_id == course_id,
                BCourseJoinRequest.status == "pending",
            )
        )
        or 0
    )
    return RosterDTO(
        items=filtered,
        counts=counts,
        pending_join_count=pending_count,
        whitelist_enabled=whitelist_enabled(session, course_id),
        whitelist=filtered_whitelist,
    )


def get_whitelist(session: Session, user: User, course_id: UUID) -> WhitelistResponseDTO:
    _course(session, course_id)
    permissions.require_course_staff(session, user, course_id)
    return WhitelistResponseDTO(
        whitelist_enabled=whitelist_enabled(session, course_id),
        items=_whitelist_entry_dtos(session, course_id),
    )


def import_whitelist(
    session: Session,
    user: User,
    course_id: UUID,
    command: WhitelistImportRequest,
    request=None,
) -> WhitelistImportResultDTO:
    course = _course(session, course_id, lock=True)
    permissions.require_course_teacher(session, user, course_id)
    _require_active_course(course)
    added, skipped = _insert_whitelist_entries(session, course_id, user, command.entries)
    if command.enable_whitelist is not None:
        _set_whitelist_enabled(session, course_id, user, command.enable_whitelist)
    session.flush()
    items = _whitelist_entry_dtos(session, course_id)
    wl_enabled = whitelist_enabled(session, course_id)
    record_audit(
        session,
        actor=user,
        action="class.whitelist.imported",
        target=("course", course_id),
        course_id=course_id,
        after={
            "added": added,
            "skipped": skipped,
            "total": len(items),
            "whitelist_enabled": wl_enabled,
        },
        request=request,
    )
    return WhitelistImportResultDTO(
        added=added,
        skipped=skipped,
        total=len(items),
        whitelist_enabled=wl_enabled,
        items=items,
    )


def remove_whitelist_entry(
    session: Session,
    user: User,
    course_id: UUID,
    entry_id: UUID,
    request=None,
) -> DeleteWhitelistEntryResultDTO:
    course = _course(session, course_id, lock=True)
    permissions.require_course_teacher(session, user, course_id)
    _require_active_course(course)
    entry = session.scalar(
        select(BCourseWhitelistEntry).where(
            BCourseWhitelistEntry.id == entry_id,
            BCourseWhitelistEntry.course_id == course_id,
        )
    )
    if entry is None:
        raise ApiError(404, "WHITELIST_ENTRY_NOT_FOUND", "白名单记录不存在。")
    before = {
        "name": entry.name,
        "student_number": entry.student_number,
        "email": entry.email,
    }
    session.delete(entry)
    session.flush()
    record_audit(
        session,
        actor=user,
        action="class.whitelist.entry_removed",
        target=("course_whitelist_entry", entry_id),
        course_id=course_id,
        before=before,
        request=request,
    )
    return DeleteWhitelistEntryResultDTO(deleted=True, entry_id=str(entry_id))


def update_whitelist_settings(
    session: Session,
    user: User,
    course_id: UUID,
    command: WhitelistSettingsRequest,
    request=None,
) -> WhitelistResponseDTO:
    course = _course(session, course_id, lock=True)
    permissions.require_course_teacher(session, user, course_id)
    _require_active_course(course)
    before_enabled = _set_whitelist_enabled(session, course_id, user, command.whitelist_enabled)
    session.flush()
    record_audit(
        session,
        actor=user,
        action="class.whitelist.settings_updated",
        target=("course", course_id),
        course_id=course_id,
        before={"whitelist_enabled": before_enabled},
        after={"whitelist_enabled": command.whitelist_enabled},
        request=request,
    )
    return WhitelistResponseDTO(
        whitelist_enabled=command.whitelist_enabled,
        items=_whitelist_entry_dtos(session, course_id),
    )


def remove_student(
    session: Session,
    user: User,
    course_id: UUID,
    student_id: UUID,
    command: RemoveStudent,
    request=None,
) -> RosterStudentDTO:
    course = _course(session, course_id, lock=True)
    permissions.require_course_teacher(session, user, course_id)
    _require_active_course(course)
    reason = require_reason(command.reason)
    member = session.scalar(
        select(CourseMember)
        .where(
            CourseMember.course_id == course_id,
            CourseMember.user_id == student_id,
            CourseMember.role == "student",
            CourseMember.left_at.is_(None),
            CourseMember.status == "active",
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if member is None:
        raise ApiError(404, "STUDENT_NOT_FOUND", "该学生不在本班级中。")
    if groups_service._group_of(session, student_id, course_id) is not None:
        raise ApiError(
            409,
            "STUDENT_IN_GROUP",
            "该学生仍在队伍中，请先在组队广场将其移出队伍。",
        )
    member.left_at = now()
    member.status = "left"
    member.lock_version += 1
    stu = session.get(User, student_id)
    notify(
        session,
        recipient=student_id,
        category="course",
        title=f"你已被移出班级《{course.name}》",
        description=f"原因：{reason}",
        target={"kind": "course", "id": course.id, "course_id": course.id},
        dedupe_key=f"b:class-student-removed:{course.id}:{student_id}:{member.lock_version}",
    )
    record_audit(
        session,
        actor=user,
        action="class.student_removed",
        target=("course_member", member.id),
        course_id=course.id,
        after={"student_id": student_id, "status": "left"},
        reason=reason,
        request=request,
    )
    session.flush()
    return RosterStudentDTO(
        id=student_id,
        name=stu.name if stu else None,
        student_number=stu.student_id if stu else None,
        email=stu.email if stu else None,
        initial=_initial(stu) if stu else "?",
        joined_at=member.joined_at,
        status="left",
        group=None,
        is_leader=False,
        in_project_group=False,
    )


def _group_progress(
    session: Session, project: Project | None
) -> tuple[GroupProgressDTO, list[MilestoneDTO]]:
    if project is None:
        return (
            GroupProgressDTO(
                state="no_project",
                milestones_total=0,
                milestones_completed=0,
                overall_percent=None,
                next_milestone=None,
                overdue_count=0,
                risk_level=None,
            ),
            [],
        )
    briefs = milestone_briefs(session, project.id)
    if not briefs:
        return (
            GroupProgressDTO(
                state="no_milestones",
                milestones_total=0,
                milestones_completed=0,
                overall_percent=None,
                next_milestone=None,
                overdue_count=0,
                risk_level=None,
            ),
            [],
        )
    total = len(briefs)
    completed = sum(1 for m in briefs if m.status == "completed")
    with_tasks = [
        m.progress_percent for m in briefs if m.task_count > 0 and m.progress_percent is not None
    ]
    overall = round(sum(with_tasks) / len(with_tasks)) if with_tasks else None
    incomplete = [m for m in briefs if m.status != "completed"]
    far_future = datetime.max.replace(tzinfo=UTC)
    incomplete.sort(
        key=lambda m: (
            0 if m.deadline is not None else 1,
            (m.deadline if m.deadline.tzinfo else m.deadline.replace(tzinfo=UTC))
            if m.deadline
            else far_future,
        )
    )
    nxt = incomplete[0] if incomplete else None
    next_ref = (
        MilestoneRefDTO(id=nxt.id, title=nxt.title, deadline=nxt.deadline, href=nxt.href)
        if nxt
        else None
    )
    overdue_count = sum(1 for m in briefs if m.overdue)
    rank: dict[str, int] = {"low": 1, "medium": 2, "high": 3}
    levels: list[RiskLevel] = [
        m.risk.level  # type: ignore[misc]
        for m in briefs
        if m.risk is not None and m.risk.level in rank
    ]
    highest: RiskLevel | None = max(levels, key=lambda lv: rank[lv]) if levels else None
    return (
        GroupProgressDTO(
            state="tracking",
            milestones_total=total,
            milestones_completed=completed,
            overall_percent=overall,
            next_milestone=next_ref,
            overdue_count=overdue_count,
            risk_level=highest,
        ),
        briefs,
    )


def _plaza_group_dto(
    session: Session,
    course: Course,
    group: ProjectGroup,
    *,
    project: Project | None = None,
    project_loaded: bool = False,
) -> tuple[PlazaGroupDTO, list[MilestoneDTO]]:
    if not project_loaded:
        project = session.scalar(
            select(Project).where(Project.group_id == group.id, Project.archived_at.is_(None))
        )
    member_rows = session.execute(
        select(GroupMember, User)
        .join(User, User.id == GroupMember.user_id)
        .where(GroupMember.group_id == group.id, GroupMember.left_at.is_(None))
        .order_by(GroupMember.joined_at, GroupMember.user_id)
        .execution_options(populate_existing=True)
    ).all()
    members: list[PlazaMemberDTO] = []
    for gm, u in member_rows:
        is_leader = group.leader_id == u.id or gm.role == "leader"
        members.append(
            PlazaMemberDTO(
                id=u.id,
                name=u.name,
                student_number=u.student_id,
                initial=_initial(u),
                is_leader=is_leader,
            )
        )
    members.sort(key=lambda m: (0 if m.is_leader else 1, (m.name or "").lower(), str(m.id)))
    count = len(members)
    has_project = project is not None
    full = count >= course.max_group_size
    accepts_drop = course.status == "active" and not group.roster_frozen and not full
    locked_reason: str | None = None
    if course.status != "active":
        locked_reason = "班级已结束"
    elif group.roster_frozen:
        locked_reason = "名单已冻结"
    elif full:
        locked_reason = "已满员"
    progress, briefs = _group_progress(session, project)
    project_ref: ProjectRefDTO | None = None
    if project is not None:
        from app.db.models import Task
        from app.modules.b.models import BTaskMeta

        p_count = c_count = 0
        p_weight = c_weight = 0.0
        for origin_val, weight_val in session.execute(
            select(BTaskMeta.origin, Task.weight)
            .select_from(Task)
            .outerjoin(BTaskMeta, BTaskMeta.task_id == Task.id)
            .where(Task.project_id == project.id)
        ).all():
            if origin_val == "ai_code":
                c_count += 1
                c_weight += float(weight_val)
            else:
                p_count += 1
                p_weight += float(weight_val)
        w_total = p_weight + c_weight
        c_share = round(c_weight / w_total, 4) if w_total > 0 else 0.0
        project_ref = ProjectRefDTO(
            id=project.id,
            name=project.name,
            href=f"/projects/{project.id}",
            planned_task_count=p_count,
            code_discovered_task_count=c_count,
            code_discovered_weight_share=c_share,
            high_expansion_warning=c_share > 0.20,
        )
    dto = PlazaGroupDTO(
        id=group.id,
        name=group.name,
        direction=group.direction,
        leader_id=group.leader_id,
        members=members,
        member_count=count,
        max_group_size=course.max_group_size,
        roster_frozen=group.roster_frozen,
        has_project=has_project,
        project=project_ref,
        lock_version=group.lock_version,
        accepts_drop=accepts_drop,
        locked_reason=locked_reason,
        members_locked=has_project or group.roster_frozen,
        progress=progress,
        href=f"/teacher/courses/{course.id}/groups/{group.id}",
    )
    return dto, briefs


def plaza(session: Session, user: User, course_id: UUID) -> PlazaDTO:
    course = _course(session, course_id)
    permissions.require_course_staff(session, user, course_id)
    groups = list(
        session.scalars(
            select(ProjectGroup)
            .where(ProjectGroup.course_id == course_id)
            .order_by(ProjectGroup.created_at, ProjectGroup.id)
        )
    )
    gids = [g.id for g in groups]
    projects_by_group: dict[UUID, Project] = {}
    if gids:
        for p in session.scalars(
            select(Project).where(Project.group_id.in_(gids), Project.archived_at.is_(None))
        ):
            if p.group_id is not None:
                projects_by_group[p.group_id] = p
    group_dtos = [
        _plaza_group_dto(
            session,
            course,
            g,
            project=projects_by_group.get(g.id),
            project_loaded=True,
        )[0]
        for g in groups
    ]
    grouped_user_ids = (
        select(GroupMember.user_id)
        .join(ProjectGroup, ProjectGroup.id == GroupMember.group_id)
        .where(ProjectGroup.course_id == course_id, GroupMember.left_at.is_(None))
    )
    ungrouped_users = list(
        session.scalars(
            select(User)
            .join(CourseMember, CourseMember.user_id == User.id)
            .where(
                CourseMember.course_id == course_id,
                CourseMember.left_at.is_(None),
                CourseMember.role == "student",
                CourseMember.status == "active",
                User.status == "active",
                User.id.not_in(grouped_user_ids),
            )
            .order_by(User.name, User.id)
        )
    )
    return PlazaDTO(
        course_id=course_id,
        groups=group_dtos,
        ungrouped=[
            PlazaMemberDTO(
                id=u.id,
                name=u.name,
                student_number=u.student_id,
                initial=_initial(u),
                is_leader=False,
            )
            for u in ungrouped_users
        ],
        formation_deadline=course.formation_deadline,
        formation_open=groups_service.formation_open(course),
        can_manage=has_staff_permission(session, user, course_id, "manage_groups"),
    )


def create_group(
    session: Session, user: User, course_id: UUID, command: TeacherCreateGroup, request=None
) -> PlazaGroupDTO:
    course = _course(session, course_id, lock=True)
    require_staff_permission(session, user, course_id, "manage_groups")
    _require_active_course(course)
    name = command.name.strip()
    if not name:
        raise ApiError(422, "GROUP_NAME_REQUIRED", "请填写队伍名称。", details={"field": "name"})
    if session.scalar(
        select(ProjectGroup.id).where(
            ProjectGroup.course_id == course_id, ProjectGroup.name == name
        )
    ):
        raise ApiError(409, "GROUP_NAME_TAKEN", "本班级已有同名队伍。", details={"field": "name"})
    group = ProjectGroup(
        course_id=course_id,
        leader_id=None,
        name=name,
        direction=(command.direction or "").strip() or None,
    )
    session.add(group)
    session.flush()
    record_audit(
        session,
        actor=user,
        action="group.teacher_created",
        target=("group", group.id),
        course_id=course_id,
        after={"name": name},
        request=request,
    )
    return _plaza_group_dto(session, course, group, project=None, project_loaded=True)[0]


def delete_group(
    session: Session, user: User, course_id: UUID, group_id: UUID, request=None
) -> DeleteGroupResultDTO:
    course = _course(session, course_id, lock=True)
    require_staff_permission(session, user, course_id, "manage_groups")
    _require_active_course(course)
    group = groups_service._group(session, group_id, lock=True)
    if group.course_id != course_id:
        raise ApiError(404, "GROUP_NOT_FOUND", "队伍不存在。")
    if group.roster_frozen:
        raise ApiError(409, "ROSTER_FROZEN", "该队伍名单已冻结，无法删除。")
    if groups_service._member_count(session, group.id) > 0:
        raise ApiError(409, "GROUP_NOT_EMPTY", "该队伍中仍有成员，无法删除。")
    has_project = session.scalar(select(Project.id).where(Project.group_id == group.id))
    if has_project is not None:
        raise ApiError(409, "GROUP_HAS_PROJECT", "该队伍已关联立项项目，无法删除。")
    group_name = group.name
    session.delete(group)
    session.flush()
    record_audit(
        session,
        actor=user,
        action="group.teacher_deleted",
        target=("group", group_id),
        course_id=course_id,
        before={"name": group_name},
        request=request,
    )
    return DeleteGroupResultDTO(deleted=True, course_id=course_id, group_id=group_id)


def assign(
    session: Session, user: User, course_id: UUID, command: Assign, request=None
) -> AssignResultDTO:
    course = _course(session, course_id, lock=True)
    require_staff_permission(session, user, course_id, "manage_groups")
    _require_active_course(course)
    member = session.scalar(
        select(CourseMember)
        .where(
            CourseMember.course_id == course_id,
            CourseMember.user_id == command.student_id,
            CourseMember.role == "student",
            CourseMember.left_at.is_(None),
            CourseMember.status == "active",
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if member is None:
        raise ApiError(404, "STUDENT_NOT_FOUND", "该学生不在本班级中。")
    src = groups_service._group_of(session, command.student_id, course_id)
    dst_id = command.to_group_id
    if (src is None and dst_id is None) or (src is not None and dst_id == src.id):
        dto = _plaza_group_dto(session, course, src)[0] if src else None
        return AssignResultDTO(student_id=command.student_id, from_group=dto, to_group=dto)
    locked: dict[UUID, ProjectGroup] = {}
    for gid in sorted({g for g in (src.id if src else None, dst_id) if g is not None}, key=str):
        g = groups_service._group(session, gid, lock=True)
        if g.course_id != course_id:
            raise ApiError(404, "GROUP_NOT_FOUND", "队伍不属于本班级。")
        locked[gid] = g
    src = locked[src.id] if src else None
    dst = locked[dst_id] if dst_id else None
    if src is not None:
        if command.from_group_version is None:
            raise ApiError(
                409,
                "VERSION_CONFLICT",
                "内容已被其他人修改，请刷新后再操作。",
                details={"current_version": src.lock_version},
            )
        require_version(src.lock_version, command.from_group_version)
    if dst is not None:
        if command.to_group_version is None:
            raise ApiError(
                409,
                "VERSION_CONFLICT",
                "内容已被其他人修改，请刷新后再操作。",
                details={"current_version": dst.lock_version},
            )
        require_version(dst.lock_version, command.to_group_version)
    if src is not None:
        if src.roster_frozen:
            raise ApiError(409, "ROSTER_FROZEN", "该队伍名单已冻结，不能移出或调整成员。")
        has_project = session.scalar(
            select(Project.id).where(Project.group_id == src.id, Project.archived_at.is_(None))
        )
        if has_project is not None:
            raise ApiError(
                409,
                "GROUP_HAS_PROJECT",
                "该队伍已立项，不能直接移出或换组。请通过成员变动流程处理。",
                details={
                    "group_id": str(src.id),
                    "member_changes_href": f"/teacher/courses/{course_id}/member-changes",
                },
            )
        gm = groups_service._current_member(session, src.id, command.student_id)
        if gm is not None:
            gm.left_at = now()
        if src.leader_id == command.student_id:
            src.leader_id = None
        src.lock_version += 1
        src.updated_at = now()
        session.flush()
    if dst is not None:
        if dst.roster_frozen:
            raise ApiError(409, "ROSTER_FROZEN", "目标队伍名单已冻结，不能分配新成员。")
        groups_service._add_member(session, dst, course, command.student_id, check_deadline=False)
        dst.lock_version += 1
        dst.updated_at = now()
        session.flush()
    student = session.get(User, command.student_id)
    reason = (command.reason or "").strip() or None
    record_audit(
        session,
        actor=user,
        action="group.teacher_assign",
        target=("course", course_id),
        course_id=course_id,
        after={
            "student_id": command.student_id,
            "from_group_id": src.id if src else None,
            "to_group_id": dst.id if dst else None,
        },
        reason=reason,
        request=request,
    )
    src_tag = str(src.id) if src else "none"
    dst_tag = str(dst.id) if dst else "none"
    ver_tag = dst.lock_version if dst else (src.lock_version if src else 0)
    dedupe_suffix = f"{command.student_id}:{src_tag}:{dst_tag}:{ver_tag}"
    notify(
        session,
        recipient=command.student_id,
        category="course",
        title=(
            f"老师已将你分配到「{dst.name}」"
            if dst is not None
            else f"老师已将你移出「{src.name if src else ''}」"
        ),
        description=f"原因：{reason}" if reason else "",
        target={"kind": "course", "id": course_id, "course_id": course_id},
        dedupe_key=f"b:teacher-assign:student:{dedupe_suffix}",
    )
    if dst is not None and dst.leader_id is not None and dst.leader_id != command.student_id:
        student_name = (student.name if student else None) or "同学"
        notify(
            session,
            recipient=dst.leader_id,
            category="course",
            title=f"老师将 {student_name} 分配进了你的小组「{dst.name}」",
            description="",
            target={"kind": "course", "id": course_id, "course_id": course_id},
            dedupe_key=f"b:teacher-assign:leader:{dedupe_suffix}",
        )
    session.flush()
    return AssignResultDTO(
        student_id=command.student_id,
        from_group=_plaza_group_dto(session, course, src)[0] if src else None,
        to_group=_plaza_group_dto(session, course, dst)[0] if dst else None,
    )


def set_leader(
    session: Session,
    user: User,
    course_id: UUID,
    group_id: UUID,
    command: SetLeader,
    request=None,
) -> PlazaGroupDTO:
    course = _course(session, course_id)
    require_staff_permission(session, user, course_id, "manage_groups")
    _require_active_course(course)
    group = groups_service._group(session, group_id, lock=True)
    if group.course_id != course_id:
        raise ApiError(404, "GROUP_NOT_FOUND", "队伍不存在。")
    require_version(group.lock_version, command.expected_version)
    if group.roster_frozen:
        raise ApiError(409, "ROSTER_FROZEN", "该队伍名单已冻结，不能更换队长。")
    if groups_service._current_member(session, group.id, command.user_id) is None:
        raise ApiError(
            422,
            "NOT_GROUP_MEMBER",
            "所选学生不是该队伍的当前成员。",
            details={"field": "user_id"},
        )
    old_leader = group.leader_id
    groups_service._set_leader(session, group, command.user_id)
    group.updated_at = now()
    session.flush()
    record_audit(
        session,
        actor=user,
        action="group.teacher_set_leader",
        target=("group", group.id),
        course_id=course_id,
        before={"leader_id": old_leader},
        after={"leader_id": command.user_id},
        request=request,
    )
    notify(
        session,
        recipient=command.user_id,
        category="course",
        title=f"老师已指定你为「{group.name}」队长",
        description="",
        target={"kind": "course", "id": course_id, "course_id": course_id},
        dedupe_key=f"b:teacher-leader:{group.id}:{group.lock_version}:new",
    )
    if old_leader is not None and old_leader != command.user_id:
        notify(
            session,
            recipient=old_leader,
            category="course",
            title=f"「{group.name}」队长已调整",
            description="",
            target={"kind": "course", "id": course_id, "course_id": course_id},
            dedupe_key=f"b:teacher-leader:{group.id}:{group.lock_version}:old",
        )
    session.flush()
    return _plaza_group_dto(session, course, group)[0]


def _build_teacher_group_analytics(
    session: Session,
    project: Project,
    members: list[TeacherGroupMemberDTO],
    *,
    locale: str | None = None,
) -> TeacherGroupAnalyticsDTO:
    """Build privacy-safe 5-dimension visual analytics for teacher group detail.

    Strictly NEVER queries or exposes raw Feishu message bodies or private discussion text.
    """
    from app.modules.c.models import Evidence
    from app.modules.d.contribution import _is_merge_commit, _non_negative_int
    from app.modules.d.models import ContributionItem, ContributionSnapshot

    loc = ai.normalize_locale(locale)
    member_ids = [m.id for m in members]
    member_id_set = set(member_ids)

    # 1. Task status breakdown & per-member task stats
    task_rows = session.scalars(select(Task).where(Task.project_id == project.id)).all()
    task_status_by_id: dict[UUID, str] = {}
    counts = {
        "completed": 0,
        "pending_verification": 0,
        "in_progress": 0,
        "pending_submission": 0,
        "not_started": 0,
    }
    for t in task_rows:
        st = t.status or "not_started"
        task_status_by_id[t.id] = st
        if st in counts:
            counts[st] += 1
        elif st == "done":
            counts["completed"] += 1
        else:
            counts["not_started"] += 1
    task_status_counts = TaskStatusCountsDTO(
        completed=counts["completed"],
        pending_verification=counts["pending_verification"],
        in_progress=counts["in_progress"],
        pending_submission=counts["pending_submission"],
        not_started=counts["not_started"],
        total=len(task_rows),
    )

    assigned_tasks_by_uid: dict[UUID, int] = {uid: 0 for uid in member_ids}
    completed_tasks_by_uid: dict[UUID, int] = {uid: 0 for uid in member_ids}
    if task_status_by_id:
        for tid, uid in session.execute(
            select(TaskAssignee.task_id, TaskAssignee.user_id).where(
                TaskAssignee.task_id.in_(list(task_status_by_id.keys()))
            )
        ).all():
            if uid in member_id_set:
                assigned_tasks_by_uid[uid] = assigned_tasks_by_uid.get(uid, 0) + 1
                if task_status_by_id.get(tid) in {"completed", "done"}:
                    completed_tasks_by_uid[uid] = completed_tasks_by_uid.get(uid, 0) + 1

    # 2. Formal evidence count per member
    formal_ev_by_uid: dict[UUID, int] = {uid: 0 for uid in member_ids}
    for ev_author, ev_cnt in session.execute(
        select(Evidence.author_id, func.count(Evidence.id))
        .where(Evidence.project_id == project.id, Evidence.status == "formal")
        .group_by(Evidence.author_id)
    ).all():
        if ev_author in member_id_set:
            formal_ev_by_uid[ev_author] = int(ev_cnt)

    # 3. GitHub code summary & per-member attribution
    directory = _load_project_member_directory(session, project.id, active_only=False)
    verified_by_account_id: dict[int, UUID] = {}
    if member_ids:
        for gh_uid, uid in session.execute(
            select(VerifiedGithubIdentity.github_user_id, VerifiedGithubIdentity.user_id).where(
                VerifiedGithubIdentity.user_id.in_(member_ids)
            )
        ).all():
            verified_by_account_id[int(gh_uid)] = uid

    def _resolve_gh_uid(row: GithubActivity) -> UUID | None:
        account_id = _row_actor_account_id(row)
        if account_id is not None and account_id in verified_by_account_id:
            return verified_by_account_id[account_id]
        if row.author_user_id is not None and row.author_user_id in member_id_set:
            return row.author_user_id
        resolved = directory.resolve_member_uid(
            None,
            (row.author_login or "").strip() or None,
            (row.author_name or "").strip(),
            (row.author_email or "").strip().lower(),
            actor_account_id=account_id,
        )
        return resolved if resolved in member_id_set else None

    total_commits = total_prs = merged_prs = 0
    total_additions = total_deletions = 0
    ci_runs = ci_passed = 0
    commits_by_uid: dict[UUID, int] = {uid: 0 for uid in member_ids}
    prs_by_uid: dict[UUID, int] = {uid: 0 for uid in member_ids}
    adds_by_uid: dict[UUID, int] = {uid: 0 for uid in member_ids}
    dels_by_uid: dict[UUID, int] = {uid: 0 for uid in member_ids}

    gh_rows = session.scalars(
        select(GithubActivity).where(
            GithubActivity.project_id == project.id,
            GithubActivity.deleted.is_(False),
        )
    ).all()
    for row in gh_rows:
        if row.kind == "commit":
            if _is_excluded_bot_author(row.author_login, row.author_name, row.author_email):
                continue
            if _is_merge_commit(row):
                continue
            total_commits += 1
            detail = row.detail if isinstance(row.detail, dict) else {}
            stats = detail.get("stats") if isinstance(detail.get("stats"), dict) else {}
            adds = (
                _non_negative_int(detail.get("additions"))
                or _non_negative_int(stats.get("additions"))
                or 0
            )
            dels = (
                _non_negative_int(detail.get("deletions"))
                or _non_negative_int(stats.get("deletions"))
                or 0
            )
            if adds == 0 and dels == 0 and isinstance(detail.get("files"), list):
                for f in detail["files"]:
                    if isinstance(f, dict):
                        adds += _non_negative_int(f.get("additions")) or 0
                        dels += _non_negative_int(f.get("deletions")) or 0
            total_additions += adds
            total_deletions += dels
            uid = _resolve_gh_uid(row)
            if uid is not None:
                commits_by_uid[uid] += 1
                adds_by_uid[uid] += adds
                dels_by_uid[uid] += dels
        elif row.kind == "pull_request":
            total_prs += 1
            if (row.state or "").lower() == "merged":
                merged_prs += 1
            uid = _resolve_gh_uid(row)
            if uid is not None:
                prs_by_uid[uid] += 1
        elif row.kind == "ci_run":
            ci_runs += 1
            if (row.state or "").lower() in {"success", "completed", "passed"}:
                ci_passed += 1

    code_summary = CodeSummaryDTO(
        total_commits=total_commits,
        total_prs=total_prs,
        merged_prs=merged_prs,
        total_additions=total_additions,
        total_deletions=total_deletions,
        net_lines=total_additions - total_deletions,
        ci_runs=ci_runs,
        ci_passed=ci_passed,
    )

    # 4. Feishu AI insight category counts ONLY (privacy-safe: NEVER reads FeishuMessage)
    linked_chats_count = int(
        session.scalar(
            select(func.count(FeishuChatLink.id)).where(FeishuChatLink.project_id == project.id)
        )
        or 0
    )
    preferred_st = "feishu_collab" if loc == "zh-Hans" else f"feishu_collab:{loc}"
    source_types = (
        (preferred_st, "feishu_collab") if preferred_st != "feishu_collab" else ("feishu_collab",)
    )
    insight_rows = session.scalars(
        select(ActivitySummary)
        .where(
            ActivitySummary.project_id == project.id,
            ActivitySummary.source_type.in_(source_types),
            ActivitySummary.status.in_(("ready", "succeeded")),
        )
        .order_by(ActivitySummary.generated_at.desc(), ActivitySummary.updated_at.desc())
    ).all()
    chosen_insight = next((r for r in insight_rows if r.source_type == preferred_st), None) or (
        insight_rows[0] if insight_rows else None
    )
    category_counts: dict[str, int] = {}
    insight_mentions_by_uid: dict[UUID, int] = {uid: 0 for uid in member_ids}
    total_insights = 0
    if chosen_insight is not None and isinstance(chosen_insight.result_json, dict):
        raw_items = chosen_insight.result_json.get("items")
        if isinstance(raw_items, list):
            total_insights = len(raw_items)
            member_names = {
                m.id: (m.name or "").strip().lower() for m in members if (m.name or "").strip()
            }
            for item in raw_items:
                if not isinstance(item, dict):
                    continue
                cat = str(item.get("category") or "decision")
                category_counts[cat] = category_counts.get(cat, 0) + 1
                haystack = " ".join(
                    str(item.get(k) or "") for k in ("title", "summary", "judgment_basis")
                ).lower()
                if haystack:
                    for uid, mname in member_names.items():
                        if mname and mname in haystack:
                            insight_mentions_by_uid[uid] += 1

    feishu_summary = FeishuSummaryDTO(
        linked_chats_count=linked_chats_count,
        total_insights=total_insights,
        category_counts=category_counts,
    )

    # 5. Formal contribution snapshot (prefer frozen, fall back to latest draft)
    snap = session.scalar(
        select(ContributionSnapshot)
        .where(
            ContributionSnapshot.project_id == project.id,
            ContributionSnapshot.status == "frozen",
        )
        .order_by(ContributionSnapshot.version_no.desc())
        .limit(1)
    )
    if snap is None:
        snap = session.scalar(
            select(ContributionSnapshot)
            .where(
                ContributionSnapshot.project_id == project.id,
                ContributionSnapshot.status == "draft",
            )
            .order_by(ContributionSnapshot.version_no.desc())
            .limit(1)
        )
    formal_share_by_uid: dict[UUID, float] = {}
    task_credit_by_uid: dict[UUID, float] = {}
    contrib_status: str = "none"
    contrib_version: int | None = None
    if snap is not None:
        contrib_status = snap.status if snap.status in {"draft", "frozen"} else "draft"
        contrib_version = snap.version_no
        for ci in session.scalars(
            select(ContributionItem).where(ContributionItem.snapshot_id == snap.id)
        ).all():
            formal_share_by_uid[ci.user_id] = round(float(ci.share), 2)
            task_credit_by_uid[ci.user_id] = round(float(ci.task_credit), 2)

    # Composite activity score across the 5 dimensions
    raw_scores: dict[UUID, float] = {}
    for m in members:
        uid = m.id
        score = (
            completed_tasks_by_uid.get(uid, 0) * 4.0
            + formal_ev_by_uid.get(uid, 0) * 2.0
            + commits_by_uid.get(uid, 0) * 1.0
            + prs_by_uid.get(uid, 0) * 3.0
            + insight_mentions_by_uid.get(uid, 0) * 1.5
        )
        raw_scores[uid] = score
    total_score = sum(raw_scores.values())

    member_analytics: list[TeacherMemberAnalyticsDTO] = []
    for m in members:
        uid = m.id
        adds = adds_by_uid.get(uid, 0)
        dels = dels_by_uid.get(uid, 0)
        act_share = round((raw_scores[uid] * 100.0) / total_score, 1) if total_score > 0 else 0.0
        member_analytics.append(
            TeacherMemberAnalyticsDTO(
                user_id=uid,
                name=m.name or m.student_number or m.email or str(uid)[:8],
                role=m.role,
                formal_share=formal_share_by_uid.get(uid, 0.0),
                task_credit=task_credit_by_uid.get(uid, 0.0),
                assigned_tasks=assigned_tasks_by_uid.get(uid, 0),
                completed_tasks=completed_tasks_by_uid.get(uid, 0),
                formal_evidence_count=formal_ev_by_uid.get(uid, 0),
                commits=commits_by_uid.get(uid, 0),
                pull_requests=prs_by_uid.get(uid, 0),
                additions=adds,
                deletions=dels,
                net_lines=adds - dels,
                feishu_insight_mentions=insight_mentions_by_uid.get(uid, 0),
                activity_share=act_share,
            )
        )

    return TeacherGroupAnalyticsDTO(
        task_status_counts=task_status_counts,
        code_summary=code_summary,
        feishu_summary=feishu_summary,
        contribution_status=contrib_status,  # type: ignore[arg-type]
        contribution_version=contrib_version,
        members=member_analytics,
    )


def _build_teacher_report_preview(
    session: Session,
    project: Project,
    *,
    locale: str | None = None,
) -> TeacherGroupReportPreviewDTO | None:
    """Return latest 7-chapter report preview & download links for teacher review."""
    from app.modules.d import reporting
    from app.modules.d.models import Report, ReportReview, ReportSnapshot

    report = session.scalar(select(Report).where(Report.project_id == project.id))
    if report is None:
        return None
    snapshots = list(
        session.scalars(
            select(ReportSnapshot)
            .where(ReportSnapshot.report_id == report.id)
            .order_by(ReportSnapshot.version_no.desc())
        ).all()
    )
    snap = next((s for s in snapshots if s.status in {"generated", "finalized"}), None) or (
        snapshots[0] if snapshots else None
    )

    reviews_rows = list(
        session.scalars(
            select(ReportReview)
            .where(ReportReview.report_id == report.id)
            .order_by(ReportReview.created_at.desc())
        ).all()
    )
    actor_ids = {r.actor_id for r in reviews_rows if r.actor_id is not None}
    actor_names = (
        {u.id: u.name for u in session.scalars(select(User).where(User.id.in_(actor_ids))).all()}
        if actor_ids
        else {}
    )
    submitted_at = next((r.created_at for r in reviews_rows if r.action == "submitted"), None)

    raw_data = snap.data_snapshot if snap and isinstance(snap.data_snapshot, dict) else {}
    meta = raw_data.get("meta") if isinstance(raw_data.get("meta"), dict) else {}
    snap_locale = ai.normalize_locale(locale or meta.get("locale"))
    raw_sections = raw_data.get("sections") if isinstance(raw_data.get("sections"), dict) else {}

    ordered_keys = [
        k
        for k in reporting.CHAPTER_ORDER
        if isinstance(raw_sections.get(k), str) and raw_sections[k].strip()
    ]
    for extra_key in raw_sections:
        if (
            extra_key not in ordered_keys
            and isinstance(raw_sections[extra_key], str)
            and raw_sections[extra_key].strip()
        ):
            ordered_keys.append(extra_key)

    sections = [
        TeacherReportSectionDTO(
            key=key,
            title=reporting._section_label(key, snap_locale),
            content=str(raw_sections[key]),
        )
        for key in ordered_keys
    ]

    can_download = snap is not None and snap.status in {"generated", "finalized"}
    return TeacherGroupReportPreviewDTO(
        report_id=report.id,
        project_id=project.id,
        status=report.status,
        version=snap.version_no if snap else None,
        locale=snap_locale,
        submitted_at=submitted_at,
        finalized_at=snap.finalized_at if snap else None,
        updated_at=report.updated_at,
        chapter_order=ordered_keys,
        sections=sections,
        markdown_download_url=(
            f"/api/v1/projects/{project.id}/reports/versions/{snap.version_no}/markdown"
            if can_download and snap is not None
            else None
        ),
        export_request_url=(
            f"/api/v1/projects/{project.id}/reports/exports" if can_download else None
        ),
        reviews=[
            TeacherReportReviewDTO(
                action=r.action,
                reason=r.reason,
                actor_name=actor_names.get(r.actor_id),
                created_at=r.created_at,
            )
            for r in reviews_rows
        ],
    )


def group_detail(
    session: Session,
    user: User,
    course_id: UUID,
    group_id: UUID,
    *,
    locale: str | None = None,
) -> TeacherGroupDetailDTO:
    course = _course(session, course_id)
    permissions.require_course_staff(session, user, course_id)
    group = groups_service._group(session, group_id)
    if group.course_id != course_id:
        raise ApiError(404, "GROUP_NOT_FOUND", "队伍不存在。")
    projects = membership_service._projects(session, group.id)
    active_project = next((p for p in projects if p.archived_at is None), None)
    plaza_dto, briefs = _plaza_group_dto(
        session, course, group, project=active_project, project_loaded=True
    )
    member_rows = session.execute(
        select(GroupMember, User)
        .join(User, User.id == GroupMember.user_id)
        .where(GroupMember.group_id == group.id, GroupMember.left_at.is_(None))
        .order_by(GroupMember.joined_at, GroupMember.user_id)
    ).all()
    members: list[TeacherGroupMemberDTO] = []
    for gm, u in member_rows:
        is_leader = group.leader_id == u.id or gm.role == "leader"
        open_tasks = membership_service._open_tasks(session, projects, u.id)
        members.append(
            TeacherGroupMemberDTO(
                id=u.id,
                name=u.name,
                student_number=u.student_id,
                email=u.email,
                role="leader" if is_leader else "member",
                joined_at=gm.joined_at,
                open_task_count=len(open_tasks),
            )
        )
    members.sort(key=lambda m: (0 if m.role == "leader" else 1, (m.name or "").lower(), str(m.id)))
    analytics = (
        _build_teacher_group_analytics(session, active_project, members, locale=locale)
        if active_project is not None
        else None
    )
    report_preview = (
        _build_teacher_report_preview(session, active_project, locale=locale)
        if active_project is not None
        else None
    )
    return TeacherGroupDetailDTO(
        group=plaza_dto,
        members=members,
        milestones=briefs,
        member_changes_href=f"/teacher/courses/{course_id}/member-changes",
        analytics=analytics,
        report_preview=report_preview,
    )


def _settings_dto(session: Session, user: User, course: Course) -> ClassSettingsDTO:
    detail = class_detail(session, user, course)
    return ClassSettingsDTO(
        **detail.model_dump(),
        description=course.description,
        archived_at=course.archived_at,
        can_delete=(
            course.status == "ended"
            and detail.student_count == 0
            and detail.group_count == 0
            and course.owner_id == user.id
            and user.global_role == "teacher"
        ),
        is_owner=course.owner_id == user.id and user.global_role == "teacher",
    )


def _next_lifecycle_version(session: Session, course_id: UUID) -> int:
    latest = session.scalar(
        select(func.max(CourseLifecycleDecision.version_no)).where(
            CourseLifecycleDecision.course_id == course_id
        )
    )
    return (latest if latest is not None else -1) + 1


def get_settings(session: Session, user: User, course_id: UUID) -> ClassSettingsDTO:
    course = _course(session, course_id)
    permissions.require_course_staff(session, user, course_id)
    return _settings_dto(session, user, course)


def update_settings(
    session: Session, user: User, course_id: UUID, command: UpdateSettings, request=None
) -> ClassSettingsDTO:
    course = _course(session, course_id, lock=True)
    permissions.require_course_teacher(session, user, course_id)
    _require_active_course(course)
    require_version(course.lock_version, command.expected_version)

    new_min = (
        command.min_group_size if command.min_group_size is not None else course.min_group_size
    )
    new_max = (
        command.max_group_size if command.max_group_size is not None else course.max_group_size
    )
    if new_min > new_max:
        raise ApiError(
            422,
            "INVALID_GROUP_SIZE",
            "最小人数不能超过最大人数。",
            details={"field": "min_group_size"},
        )
    new_form = (
        command.formation_deadline
        if command.formation_deadline is not None
        else course.formation_deadline
    )
    new_proj = (
        command.project_deadline
        if command.project_deadline is not None
        else course.project_deadline
    )
    if new_form is not None and new_proj is not None and new_form > new_proj:
        raise ApiError(
            422,
            "DEADLINE_ORDER_INVALID",
            "组队截止时间不能晚于项目结项截止时间。",
            details={"field": "formation_deadline"},
        )

    before = {
        "name": course.name,
        "semester": course.semester,
        "college": course.college,
        "join_mode": join_mode(session, course_id),
    }
    if command.name is not None:
        course.name = command.name.strip()
    if command.semester is not None:
        course.semester = command.semester.strip()
    if command.college is not None:
        course.college = command.college.strip()
    if command.description is not None:
        course.description = command.description.strip() or None
    course.min_group_size = new_min
    course.max_group_size = new_max
    course.formation_deadline = new_form
    course.project_deadline = new_proj
    ts = now()
    course.lock_version += 1
    course.updated_at = ts

    if command.join_mode is not None:
        policy = session.get(BCourseJoinPolicy, course_id)
        if policy is None:
            session.add(
                BCourseJoinPolicy(
                    course_id=course_id, mode=command.join_mode, updated_by=user.id, updated_at=ts
                )
            )
        else:
            policy.mode = command.join_mode
            policy.updated_by = user.id
            policy.updated_at = ts

    session.flush()
    record_audit(
        session,
        actor=user,
        action="class.settings_updated",
        target=("course", course_id),
        course_id=course_id,
        before=before,
        after={
            "name": course.name,
            "semester": course.semester,
            "college": course.college,
            "join_mode": join_mode(session, course_id),
            "lock_version": course.lock_version,
        },
        request=request,
    )
    return _settings_dto(session, user, course)


def end_class(
    session: Session, user: User, course_id: UUID, command: EndClass, request=None
) -> ClassSettingsDTO:
    course = _course(session, course_id, lock=True)
    permissions.require_course_teacher(session, user, course_id)
    reason = require_reason(command.reason)
    require_version(course.lock_version, command.expected_version)
    if course.status != "active":
        raise ApiError(409, "COURSE_NOT_ACTIVE", "只有进行中的班级可以结束课程。")

    ts = now()
    before = course_data(course)
    course.status = "ended"
    course.lock_version += 1
    course.updated_at = ts
    session.add(
        CourseLifecycleDecision(
            course_id=course_id,
            actor_id=user.id,
            version_no=_next_lifecycle_version(session, course_id),
            action="end",
            reason=reason,
            before_json=before,
            after_json=course_data(course),
            created_at=ts,
        )
    )
    session.flush()

    member_uids = session.scalars(
        select(CourseMember.user_id).where(
            CourseMember.course_id == course_id,
            CourseMember.status == "active",
            CourseMember.left_at.is_(None),
        )
    ).all()
    for uid in set(member_uids) - {user.id}:
        notify(
            session,
            recipient=uid,
            category="course",
            title=f"「{course.name}」已结课",
            description=f"教师已结束本课程（{reason}），现有记录保留为只读。",
            target={"kind": "course", "id": course_id, "course_id": course_id},
            dedupe_key=f"course_end:{course_id}:{course.lock_version}",
        )
    record_audit(
        session,
        actor=user,
        action="class.ended",
        target=("course", course_id),
        course_id=course_id,
        before={"status": "active"},
        after={"status": "ended"},
        reason=reason,
        request=request,
    )
    return _settings_dto(session, user, course)


def archive_class(
    session: Session, user: User, course_id: UUID, command: ArchiveClass, request=None
) -> ClassSettingsDTO:
    course = _course(session, course_id, lock=True)
    permissions.require_course_teacher(session, user, course_id)
    require_version(course.lock_version, command.expected_version)
    ts = now()
    if course.status == "active":
        before = course_data(course)
        course.status = "ended"
        session.add(
            CourseLifecycleDecision(
                course_id=course_id,
                actor_id=user.id,
                version_no=_next_lifecycle_version(session, course_id),
                action="end",
                reason="归档并结束课程",
                before_json=before,
                after_json=course_data(course),
                created_at=ts,
            )
        )
    course.archived_at = ts
    course.lock_version += 1
    course.updated_at = ts
    session.flush()
    record_audit(
        session,
        actor=user,
        action="class.archived",
        target=("course", course_id),
        course_id=course_id,
        after={"status": course.status, "archived_at": ts.isoformat()},
        request=request,
    )
    return _settings_dto(session, user, course)


def reopen_class(
    session: Session, user: User, course_id: UUID, command: ReopenClass, request=None
) -> ClassSettingsDTO:
    course = _course(session, course_id, lock=True)
    permissions.require_course_teacher(session, user, course_id)
    reason = require_reason(command.reason)
    require_version(course.lock_version, command.expected_version)
    if course.status != "ended":
        raise ApiError(409, "COURSE_NOT_ENDED", "只有已结束的班级可以重新开启。")

    ts = now()
    before = course_data(course)
    course.status = "active"
    course.archived_at = None
    course.lock_version += 1
    course.updated_at = ts
    session.add(
        CourseLifecycleDecision(
            course_id=course_id,
            actor_id=user.id,
            version_no=_next_lifecycle_version(session, course_id),
            action="publish",
            reason=f"重开课程：{reason}",
            before_json=before,
            after_json=course_data(course),
            created_at=ts,
        )
    )
    session.flush()
    record_audit(
        session,
        actor=user,
        action="class.reopened",
        target=("course", course_id),
        course_id=course_id,
        before={"status": "ended"},
        after={"status": "active"},
        reason=reason,
        request=request,
    )
    return _settings_dto(session, user, course)


def delete_class(
    session: Session, user: User, course_id: UUID, request=None
) -> DeleteClassResultDTO:
    course = require_course_owner(session, user, course_id)
    if course.status != "ended":
        raise ApiError(409, "COURSE_NOT_ENDED", "请先结束课程后再删除空班级。")

    active_students = session.scalar(
        select(func.count(CourseMember.id)).where(
            CourseMember.course_id == course_id,
            CourseMember.role == "student",
            CourseMember.left_at.is_(None),
            CourseMember.status == "active",
        )
    )
    group_count = session.scalar(
        select(func.count(ProjectGroup.id)).where(ProjectGroup.course_id == course_id)
    )
    if (active_students or 0) > 0 or (group_count or 0) > 0:
        raise ApiError(409, "COURSE_HAS_STUDENTS", "班级内仍有学生或队伍，无法删除。")

    course_code = course.code
    session.execute(delete(CourseInvite).where(CourseInvite.course_id == course_id))
    session.execute(delete(CourseCodeRegistry).where(CourseCodeRegistry.course_id == course_id))
    session.execute(
        delete(CourseLifecycleDecision).where(CourseLifecycleDecision.course_id == course_id)
    )
    session.execute(delete(BCourseJoinRequest).where(BCourseJoinRequest.course_id == course_id))
    session.execute(
        delete(BCourseWhitelistEntry).where(BCourseWhitelistEntry.course_id == course_id)
    )
    session.execute(delete(BCourseJoinPolicy).where(BCourseJoinPolicy.course_id == course_id))
    session.execute(
        delete(BCourseProjectTemplate).where(BCourseProjectTemplate.course_id == course_id)
    )
    session.execute(
        delete(BCourseAppealDecision).where(
            BCourseAppealDecision.appeal_id.in_(
                select(BCourseAppeal.id).where(BCourseAppeal.course_id == course_id)
            )
        )
    )
    session.execute(delete(BCourseAppeal).where(BCourseAppeal.course_id == course_id))
    session.execute(
        delete(BAnnouncementRead).where(
            BAnnouncementRead.announcement_id.in_(
                select(BCourseAnnouncement.id).where(BCourseAnnouncement.course_id == course_id)
            )
        )
    )
    session.execute(delete(BCourseAnnouncement).where(BCourseAnnouncement.course_id == course_id))
    session.execute(
        delete(BCourseMaterialVersion).where(
            BCourseMaterialVersion.material_id.in_(
                select(BCourseMaterialItem.id).where(BCourseMaterialItem.course_id == course_id)
            )
        )
    )
    session.execute(delete(BCourseMaterialItem).where(BCourseMaterialItem.course_id == course_id))
    session.execute(delete(BCourseFileFolder).where(BCourseFileFolder.course_id == course_id))
    session.execute(delete(BCourseRuleVersion).where(BCourseRuleVersion.course_id == course_id))
    session.execute(delete(CourseMember).where(CourseMember.course_id == course_id))
    session.execute(delete(CourseStaff).where(CourseStaff.course_id == course_id))
    session.delete(course)
    session.flush()
    record_audit(
        session,
        actor=user,
        action="class.deleted",
        target=("course", course_id),
        before={"code": course_code},
        request=request,
    )
    return DeleteClassResultDTO(deleted=True, course_id=course_id)


# ---------------------------------------------------------------- Auto-group import from table

_GROUP_HEADER_TOKENS = frozenset(
    {
        "group",
        "group_name",
        "groupname",
        "team",
        "team_name",
        "teamname",
        "组名",
        "小组",
        "小组名",
        "小组名称",
        "队伍",
        "队伍名",
        "队伍名称",
        "組名",
        "小組",
        "小組名稱",
        "隊伍",
        "隊伍名稱",
    }
)
_STUDENT_HEADER_TOKENS = frozenset(
    {
        "student",
        "student_id",
        "student_no",
        "student_number",
        "identifier",
        "member",
        "members",
        "member1",
        "email",
        "name",
        "学号",
        "成员",
        "成员1",
        "姓名",
        "邮箱",
        "组员",
        "學號",
        "成員",
        "成員1",
        "組員",
    }
)
_LEADER_ROLE_TOKENS = frozenset({"leader", "captain", "lead", "组长", "队长", "組長", "隊長"})
_MEMBER_ROLE_TOKENS = frozenset({"member", "student", "成员", "组员", "成員", "組員"})
_ALL_ROLE_TOKENS = _LEADER_ROLE_TOKENS | _MEMBER_ROLE_TOKENS
_INLINE_LEADER_RE = re.compile(
    r"(?:\s*[\(\[（【]\s*(?:leader|captain|lead|组长|队长|組長|隊長)\s*[\)\]）】]\s*)$",
    re.IGNORECASE,
)


def _strip_leader_marker(token: str) -> tuple[str, bool]:
    cleaned = token.strip()
    is_leader = False
    if cleaned.startswith("*"):
        is_leader = True
        cleaned = cleaned[1:].strip()
    if _INLINE_LEADER_RE.search(cleaned):
        is_leader = True
        cleaned = _INLINE_LEADER_RE.sub("", cleaned).strip()
    return cleaned, is_leader


def _split_import_line(line: str) -> list[str]:
    stripped = line.strip()
    if not stripped:
        return []
    # Support "GroupName: Member1, Member2" or "GroupName：Member1、Member2"
    if (
        "," not in stripped and "\t" not in stripped and ";" not in stripped and "|" not in stripped
    ) and (":" in stripped or "：" in stripped):
        sep = "：" if "：" in stripped else ":"
        head, rest = stripped.split(sep, 1)
        members = [p.strip() for p in re.split(r"[、，,;/]+", rest.strip()) if p.strip()]
        return [head.strip(), *members]

    if "\t" in stripped:
        raw_cells = next(csv.reader(io.StringIO(stripped), delimiter="\t"))
    elif "|" in stripped and "," not in stripped:
        raw_cells = [c.strip() for c in stripped.strip("|").split("|")]
    elif ";" in stripped and "," not in stripped:
        raw_cells = next(csv.reader(io.StringIO(stripped), delimiter=";"))
    else:
        normalized = stripped.replace("，", ",")
        raw_cells = next(csv.reader(io.StringIO(normalized), delimiter=","))
    return [c.strip() for c in raw_cells if c.strip()]


def _parse_group_import_rows(
    raw_text: str,
) -> tuple[list[tuple[int, str, str, bool]], list[tuple[int, str, str]]]:
    """Parse CSV/TSV/WeChat table text into (entries, invalid_rows).

    Each entry is ``(line_no, group_name, student_identifier, explicit_leader)``.
    """
    text = raw_text.lstrip("\ufeff")
    entries: list[tuple[int, str, str, bool]] = []
    invalid_rows: list[tuple[int, str, str]] = []
    saw_data = False

    for line_no, raw_line in enumerate(text.splitlines(), start=1):
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        cells = _split_import_line(stripped)
        if not cells:
            continue
        if not saw_data and len(cells) >= 2:
            c0 = cells[0].strip().lower()
            c1 = cells[1].strip().lower()
            if c0 in _GROUP_HEADER_TOKENS and (
                c1 in _STUDENT_HEADER_TOKENS or c1.startswith("member") or c1.startswith("student")
            ):
                saw_data = True
                continue
        saw_data = True

        group_name = cells[0].strip()
        if len(cells) < 2 or not group_name:
            invalid_rows.append((line_no, group_name, stripped[:120]))
            continue

        if len(cells) == 2:
            sub_tokens = [t.strip() for t in re.split(r"[、]+", cells[1]) if t.strip()]
            for tok in sub_tokens:
                ident, is_lead = _strip_leader_marker(tok)
                if ident:
                    entries.append((line_no, group_name, ident, is_lead))
        elif len(cells) == 3 and cells[2].strip().lower() in _ALL_ROLE_TOKENS:
            ident, marker_lead = _strip_leader_marker(cells[1])
            role_lead = cells[2].strip().lower() in _LEADER_ROLE_TOKENS
            if ident:
                entries.append((line_no, group_name, ident, marker_lead or role_lead))
        else:
            # Wide format: group_name, member1, member2, ...
            for raw_cell in cells[1:]:
                for tok in re.split(r"[、]+", raw_cell):
                    ident, is_lead = _strip_leader_marker(tok)
                    if ident:
                        entries.append((line_no, group_name, ident, is_lead))

    return entries, invalid_rows


def _import_msg(locale: str, zh_hans: str, zh_hant: str, en: str) -> str:
    if locale == "en":
        return en
    if locale == "zh-Hant":
        return zh_hant
    return zh_hans


def import_groups(
    session: Session,
    user: User,
    course_id: UUID,
    command: GroupImportRequest,
    request=None,
) -> GroupImportResultDTO:
    """Parse grouping table text, create missing teams, assign matched students, and set leaders."""
    course = _course(session, course_id, lock=True)
    require_staff_permission(session, user, course_id, "manage_groups")
    _require_active_course(course)
    loc = ai.normalize_locale(command.locale)

    entries, invalid_rows = _parse_group_import_rows(command.raw_text)
    errors: list[GroupImportErrorDTO] = []
    skipped: list[GroupImportSkipDTO] = []
    assigned_students: list[ImportedStudentAssignmentDTO] = []

    for line_no, gname, raw_snippet in invalid_rows:
        errors.append(
            GroupImportErrorDTO(
                line=line_no,
                group_name=gname,
                identifier=raw_snippet,
                code="INVALID_ROW",
                message=_import_msg(
                    loc,
                    "该行缺少队伍名称或学生标识，已忽略。",
                    "該行缺少隊伍名稱或學生標識，已忽略。",
                    "Row is missing a team name or student identifier.",
                ),
            )
        )

    # Load all active course students + verified school emails for matching
    student_rows = _active_course_students(session, course_id)
    active_users = [u for _, u in student_rows if u.status == "active"]
    active_uids = [u.id for u in active_users]
    school_emails_by_uid: dict[UUID, list[str]] = {}
    if active_uids:
        for uid, semail in session.execute(
            select(SchoolEmailBinding.user_id, SchoolEmailBinding.school_email).where(
                SchoolEmailBinding.user_id.in_(active_uids),
                SchoolEmailBinding.verified_at.is_not(None),
            )
        ).all():
            if semail:
                school_emails_by_uid.setdefault(uid, []).append(semail.strip().lower())

    by_student_id: dict[str, list[User]] = {}
    by_email: dict[str, list[User]] = {}
    by_name: dict[str, list[User]] = {}
    for stu in active_users:
        if stu.student_id and stu.student_id.strip():
            by_student_id.setdefault(stu.student_id.strip().lower(), []).append(stu)
        if stu.email and stu.email.strip():
            by_email.setdefault(stu.email.strip().lower(), []).append(stu)
        for semail in school_emails_by_uid.get(stu.id, []):
            by_email.setdefault(semail, []).append(stu)
        if stu.name and stu.name.strip():
            by_name.setdefault(stu.name.strip().lower(), []).append(stu)

    def _resolve_student(identifier: str) -> tuple[User | None, str | None]:
        key = identifier.strip().lower()
        for bucket in (by_student_id, by_email, by_name):
            matches = bucket.get(key)
            if matches:
                unique = {u.id: u for u in matches}
                if len(unique) == 1:
                    return next(iter(unique.values())), None
                return None, "AMBIGUOUS_STUDENT"
        return None, "STUDENT_NOT_FOUND"

    # Load existing groups and current student->group memberships
    existing_groups = list(
        session.scalars(
            select(ProjectGroup)
            .where(ProjectGroup.course_id == course_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).all()
    )
    groups_by_key: dict[str, ProjectGroup] = {g.name.strip().lower(): g for g in existing_groups}
    member_count_by_group: dict[UUID, int] = {
        g.id: groups_service._member_count(session, g.id) for g in existing_groups
    }
    current_group_by_student: dict[UUID, UUID] = {}
    if existing_groups:
        for gid, uid in session.execute(
            select(GroupMember.group_id, GroupMember.user_id).where(
                GroupMember.group_id.in_([g.id for g in existing_groups]),
                GroupMember.left_at.is_(None),
            )
        ).all():
            current_group_by_student[uid] = gid

    created_group_ids: list[UUID] = []
    seen_students_in_payload: set[UUID] = set()
    explicit_leader_by_group: dict[UUID, UUID] = {}
    first_assigned_by_group: dict[UUID, UUID] = {}
    touched_groups: set[UUID] = set()

    for line_no, raw_gname, identifier, explicit_leader in entries:
        gname = raw_gname.strip()[:160]
        if not gname:
            errors.append(
                GroupImportErrorDTO(
                    line=line_no,
                    group_name=raw_gname,
                    identifier=identifier,
                    code="INVALID_ROW",
                    message=_import_msg(
                        loc,
                        "队伍名称不能为空。",
                        "隊伍名稱不能為空。",
                        "Team name must not be empty.",
                    ),
                )
            )
            continue

        student, err_code = _resolve_student(identifier)
        if student is None:
            errors.append(
                GroupImportErrorDTO(
                    line=line_no,
                    group_name=gname,
                    identifier=identifier,
                    code=err_code or "STUDENT_NOT_FOUND",
                    message=(
                        _import_msg(
                            loc,
                            f"班级内存在多名同名学生「{identifier}」，请改用学号或邮箱匹配。",
                            f"班級內存在多名同名學生「{identifier}」，請改用學號或信箱比對。",
                            f"Multiple students match '{identifier}'; use student ID or email.",
                        )
                        if err_code == "AMBIGUOUS_STUDENT"
                        else _import_msg(
                            loc,
                            f"未在本班级在读学生中找到「{identifier}」。",
                            f"未在本班級在讀學生中找到「{identifier}」。",
                            f"Active student '{identifier}' was not found in this course.",
                        )
                    ),
                )
            )
            continue

        if student.id in seen_students_in_payload:
            skipped.append(
                GroupImportSkipDTO(
                    line=line_no,
                    group_name=gname,
                    identifier=identifier,
                    reason="duplicate_in_input",
                )
            )
            continue
        seen_students_in_payload.add(student.id)

        gkey = gname.lower()
        group = groups_by_key.get(gkey)
        if group is None:
            group = ProjectGroup(
                course_id=course_id,
                leader_id=None,
                name=gname,
                direction=None,
            )
            session.add(group)
            session.flush()
            groups_by_key[gkey] = group
            member_count_by_group[group.id] = 0
            created_group_ids.append(group.id)

        existing_gid = current_group_by_student.get(student.id)
        if existing_gid is not None:
            if existing_gid == group.id:
                if explicit_leader and not group.roster_frozen:
                    explicit_leader_by_group[group.id] = student.id
                skipped.append(
                    GroupImportSkipDTO(
                        line=line_no,
                        group_name=group.name,
                        identifier=identifier,
                        reason="already_in_group",
                    )
                )
            else:
                skipped.append(
                    GroupImportSkipDTO(
                        line=line_no,
                        group_name=group.name,
                        identifier=identifier,
                        reason="already_in_other_group",
                    )
                )
            continue

        if group.roster_frozen:
            errors.append(
                GroupImportErrorDTO(
                    line=line_no,
                    group_name=group.name,
                    identifier=identifier,
                    code="ROSTER_FROZEN",
                    message=_import_msg(
                        loc,
                        f"队伍「{group.name}」名单已冻结，无法分配新成员。",
                        f"隊伍「{group.name}」名單已凍結，無法分配新成員。",
                        f"Team '{group.name}' roster is frozen and cannot accept new members.",
                    ),
                )
            )
            continue

        if member_count_by_group.get(group.id, 0) >= course.max_group_size:
            errors.append(
                GroupImportErrorDTO(
                    line=line_no,
                    group_name=group.name,
                    identifier=identifier,
                    code="GROUP_FULL",
                    message=_import_msg(
                        loc,
                        f"队伍「{group.name}」已达到人数上限（{course.max_group_size} 人）。",
                        f"隊伍「{group.name}」已達到人數上限（{course.max_group_size} 人）。",
                        f"Team '{group.name}' reached max size ({course.max_group_size}).",
                    ),
                )
            )
            continue

        groups_service._add_member(session, group, course, student.id, check_deadline=False)
        member_count_by_group[group.id] = member_count_by_group.get(group.id, 0) + 1
        current_group_by_student[student.id] = group.id
        touched_groups.add(group.id)
        first_assigned_by_group.setdefault(group.id, student.id)
        if explicit_leader:
            explicit_leader_by_group[group.id] = student.id
        assigned_students.append(
            ImportedStudentAssignmentDTO(
                student_id=student.id,
                student_name=student.name,
                student_number=student.student_id,
                group_id=group.id,
                group_name=group.name,
                is_leader=False,
            )
        )

    # Finalize leaders & bump versions on touched groups
    groups_by_id = {g.id: g for g in groups_by_key.values()}
    leader_set_groups: set[UUID] = set()
    for gid, leader_uid in explicit_leader_by_group.items():
        grp = groups_by_id.get(gid)
        if grp is not None and not grp.roster_frozen:
            groups_service._set_leader(session, grp, leader_uid)
            grp.updated_at = now()
            leader_set_groups.add(gid)

    for gid in touched_groups:
        grp = groups_by_id.get(gid)
        if grp is None:
            continue
        if grp.leader_id is None and gid in first_assigned_by_group:
            groups_service._set_leader(session, grp, first_assigned_by_group[gid])
            leader_set_groups.add(gid)
        if gid not in leader_set_groups:
            grp.lock_version += 1
        grp.updated_at = now()

    # Reflect final leader status in assignment rows & notify assigned students
    ts_tag = int(now().timestamp())
    for row in assigned_students:
        grp = groups_by_id.get(row.group_id)
        if grp is not None and grp.leader_id == row.student_id:
            row.is_leader = True
        notify(
            session,
            recipient=row.student_id,
            category="course",
            title=_import_msg(
                loc,
                f"老师已将你分配到「{row.group_name}」",
                f"老師已將你分配到「{row.group_name}」",
                f'Your instructor assigned you to team "{row.group_name}"',
            ),
            description=_import_msg(
                loc,
                f"来自班级《{course.name}》批量分组导入",
                f"來自班級《{course.name}》批次分組匯入",
                f"Imported via class grouping table in {course.name}",
            ),
            target={"kind": "course", "id": course_id, "course_id": course_id},
            dedupe_key=f"b:teacher-import:{course_id}:{row.group_id}:{row.student_id}:{ts_tag}",
        )

    session.flush()
    created_groups_dto = [
        ImportedGroupSummaryDTO(
            id=groups_by_id[gid].id,
            name=groups_by_id[gid].name,
            member_count=member_count_by_group.get(gid, 0),
            leader_id=groups_by_id[gid].leader_id,
        )
        for gid in created_group_ids
        if gid in groups_by_id
    ]
    record_audit(
        session,
        actor=user,
        action="group.teacher_import",
        target=("course", course_id),
        course_id=course_id,
        after={
            "created_groups_count": len(created_groups_dto),
            "assigned_students_count": len(assigned_students),
            "skipped_count": len(skipped),
            "errors_count": len(errors),
        },
        request=request,
    )
    return GroupImportResultDTO(
        created_groups=created_groups_dto,
        assigned_students=assigned_students,
        skipped=skipped,
        errors=errors,
        summary=GroupImportSummaryDTO(
            created_groups_count=len(created_groups_dto),
            assigned_students_count=len(assigned_students),
            skipped_count=len(skipped),
            errors_count=len(errors),
        ),
    )


# ---------------------------------------------------------------- Teacher send class notification


def send_class_notification(
    session: Session,
    user: User,
    course_id: UUID,
    command: SendClassNotificationRequest,
    request=None,
) -> SendClassNotificationResultDTO:
    """Send a targeted in-app notification to students in a course (writes to a_notifications)."""
    course = _course(session, course_id)
    require_staff_permission(session, user, course_id, "post_announcements")
    _require_active_course(course)
    loc = ai.normalize_locale(command.locale)

    group_name: str | None = None
    target_student_ids: list[UUID] = []

    if command.target_scope == "group":
        assert command.group_id is not None
        group = groups_service._group(session, command.group_id)
        if group.course_id != course_id:
            raise ApiError(404, "GROUP_NOT_FOUND", "队伍不属于本班级。")
        group_name = group.name
        target_student_ids = list(
            session.scalars(
                select(GroupMember.user_id)
                .join(
                    CourseMember,
                    (CourseMember.user_id == GroupMember.user_id)
                    & (CourseMember.course_id == course_id)
                    & (CourseMember.role == "student")
                    & (CourseMember.status == "active")
                    & (CourseMember.left_at.is_(None)),
                )
                .where(GroupMember.group_id == group.id, GroupMember.left_at.is_(None))
            ).all()
        )
    elif command.target_scope == "ungrouped":
        grouped_subq = (
            select(GroupMember.user_id)
            .join(ProjectGroup, ProjectGroup.id == GroupMember.group_id)
            .where(ProjectGroup.course_id == course_id, GroupMember.left_at.is_(None))
        )
        target_student_ids = list(
            session.scalars(
                select(CourseMember.user_id)
                .join(User, User.id == CourseMember.user_id)
                .where(
                    CourseMember.course_id == course_id,
                    CourseMember.role == "student",
                    CourseMember.status == "active",
                    CourseMember.left_at.is_(None),
                    User.status == "active",
                    CourseMember.user_id.not_in(grouped_subq),
                )
            ).all()
        )
    else:
        target_student_ids = [
            u.id for _, u in _active_course_students(session, course_id) if u.status == "active"
        ]

    # Preserve unique recipient order
    unique_recipients = list(dict.fromkeys(target_student_ids))
    batch_id = uuid4()
    created_at = now()

    prefix = _import_msg(
        loc,
        f"[{course.name}] ",
        f"[{course.name}] ",
        f"[{course.name}] ",
    )
    note_title = f"{prefix}{command.title}"[:300]
    note_desc = command.body[:2000]
    sent_count = 0
    for uid in unique_recipients:
        notify(
            session,
            recipient=uid,
            category="course",
            title=note_title,
            description=note_desc,
            target={"kind": "course", "id": course_id, "course_id": course_id},
            dedupe_key=f"teacher_notif:{batch_id}:{uid}",
        )
        sent_count += 1

    record_audit(
        session,
        actor=user,
        action="course.notification.sent",
        target=("course_notification", batch_id),
        course_id=course_id,
        after={
            "batch_id": str(batch_id),
            "title": command.title,
            "body": command.body,
            "target_scope": command.target_scope,
            "group_id": str(command.group_id) if command.group_id else None,
            "group_name": group_name,
            "sent_count": sent_count,
            "recipients_count": len(unique_recipients),
        },
        request=request,
    )
    session.flush()
    return SendClassNotificationResultDTO(
        batch_id=batch_id,
        course_id=course_id,
        title=command.title,
        body=command.body,
        target_scope=command.target_scope,
        group_id=command.group_id,
        group_name=group_name,
        sent_count=sent_count,
        recipients_count=len(unique_recipients),
        created_at=created_at,
    )


def list_sent_class_notifications(
    session: Session, user: User, course_id: UUID
) -> SentClassNotificationsDTO:
    """List class notifications sent by course staff (backed by immutable a_audit_events)."""
    _course(session, course_id)
    permissions.require_course_staff(session, user, course_id)
    can_send = has_staff_permission(session, user, course_id, "post_announcements")

    rows = list(
        session.scalars(
            select(AuditEvent)
            .where(
                AuditEvent.course_id == course_id,
                AuditEvent.action == "course.notification.sent",
            )
            .order_by(AuditEvent.occurred_at.desc(), AuditEvent.id.desc())
            .limit(50)
        ).all()
    )
    actor_ids = {r.actor_id for r in rows if r.actor_id is not None}
    actor_names = (
        {u.id: u.name for u in session.scalars(select(User).where(User.id.in_(actor_ids))).all()}
        if actor_ids
        else {}
    )
    items: list[SentClassNotificationItemDTO] = []
    for row in rows:
        meta = row.after_json if isinstance(row.after_json, dict) else {}
        try:
            batch_uuid = UUID(str(meta.get("batch_id") or row.target_id))
        except ValueError:
            batch_uuid = row.id
        raw_gid = meta.get("group_id")
        try:
            gid = UUID(str(raw_gid)) if raw_gid else None
        except ValueError:
            gid = None
        scope_val = str(meta.get("target_scope") or "all")
        if scope_val not in {"all", "group", "ungrouped"}:
            scope_val = "all"
        items.append(
            SentClassNotificationItemDTO(
                batch_id=batch_uuid,
                title=str(meta.get("title") or ""),
                body=str(meta.get("body") or ""),
                target_scope=scope_val,  # type: ignore[arg-type]
                group_id=gid,
                group_name=meta.get("group_name"),
                sent_count=int(meta.get("sent_count") or 0),
                recipients_count=int(meta.get("recipients_count") or 0),
                sender_id=row.actor_id,
                sender_name=actor_names.get(row.actor_id) if row.actor_id else None,
                created_at=row.occurred_at,
            )
        )
    return SentClassNotificationsDTO(course_id=course_id, can_send=can_send, items=items)
