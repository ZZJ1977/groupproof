# ruff: noqa: E501
"""Idempotent, strictly local-only English demo seed script for video recording.

Creates a complete 100% English dataset aligned with Alembic head 0047/0048:
- 11 active verified MUST accounts (teacher, TA, Team Alpha, Team Nova,
  ungrouped pool, and one pending join applicant);
- Active course CS301-EN-DEMO (Software Engineering, Fall 2026);
- Course project "GroupProof" for Team Alpha with 4 modules, 12 tasks across
  all lifecycle statuses, 3 milestones, frozen baseline v1 & plan v1,
  GitHub repo link + commits/PRs/CI + English AI summaries, Feishu chat link +
  messages + English AI collaboration conclusions, SHA-256 project file +
  candidate/formal evidence, completed & pending_verification acceptance flows,
  Contribution v2 draft snapshot, and a 7-chapter English Final Report;
- Team Nova lightweight course project "Nova Analytics Hub";
- Standalone independent project "Campus Route Planner" owned by demo-en-lead.

Run from services/api:

    APP_ENV=development .venv/bin/python -m scripts.seed_en_video_demo
"""

from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth.models import (
    AcademicIdentityCheck,
    PasswordCredential,
    SchoolEmailBinding,
    TeacherApplication,
    VerifiedGithubIdentity,
)
from app.auth.security import hash_password, normalize_email, normalize_username
from app.auth.services.registration import review_basis
from app.db.models import (
    AcceptanceCriterion,
    BaselineConfirmation,
    BaselineVersion,
    Course,
    CourseMember,
    CourseStaff,
    FunctionalModule,
    GroupMember,
    Milestone,
    PlanConfirmation,
    PlanVersion,
    ProgressEvent,
    Project,
    ProjectGroup,
    ProjectMember,
    Requirement,
    RequirementSourceReference,
    SourceReference,
    Task,
    TaskAssignee,
    TaskDependency,
    TaskMilestone,
    TaskRequirement,
    User,
)
from app.db.seed import require_seed_environment
from app.db.session import SessionLocal
from app.db.settings import get_database_url
from app.modules.a.activity_summary import (
    PROMPT_VERSION as GH_SUMMARY_PROMPT_VERSION,
)
from app.modules.a.activity_summary import (
    build_input as build_gh_summary_input,
)
from app.modules.a.activity_summary import (
    input_hash as gh_summary_input_hash,
)
from app.modules.a.feishu_insights import (
    PROMPT_VERSION as FEISHU_PROMPT_VERSION,
)
from app.modules.a.feishu_insights import (
    SOURCE_TYPE as FEISHU_SOURCE_TYPE,
)
from app.modules.a.feishu_insights import (
    _load_project_context as load_feishu_context,
)
from app.modules.a.models import (
    ActionItem,
    ActivitySummary,
    FeishuChatLink,
    FeishuMessage,
    FeishuMessageVersion,
    GithubActivity,
    GithubRepoLink,
    GithubUserLink,
    UploadReceipt,
)
from app.modules.a.storage import PG_LOB_BUCKET, PG_LOB_PROVIDER, write_pg_lob_bytes
from app.modules.b.models import (
    BBaselineScope,
    BCourseAnnouncement,
    BCourseJoinPolicy,
    BCourseJoinRequest,
    BCourseProjectTemplate,
    BCourseRuleVersion,
    BMilestoneDeliverable,
    BModuleMeta,
    BPlanConfirmationSnapshot,
    BProjectCounter,
    BProjectMaterial,
    BProjectSchedule,
    BRequirementCode,
    BRequirementMeta,
    BRequirementVersion,
    BTaskMeta,
    BTaskVersion,
)
from app.modules.b.teacher_permissions import ALL_PERMISSIONS
from app.modules.c.activity_models import ActivityRecordState
from app.modules.c.files_models import FileDecision, FileVersion, LogicalFile
from app.modules.c.governance_models import (
    CourseCodeRegistry,
    CourseInvite,
    CourseLifecycleDecision,
)
from app.modules.c.integration_events import content_hash as c_content_hash
from app.modules.c.models import (
    Evidence,
    EvidenceCriterion,
    EvidenceDecision,
    EvidenceSourceSnapshot,
)
from app.modules.d.contribution import (
    calculate as calculate_contribution,
)
from app.modules.d.contribution import (
    current_basis_hash,
)
from app.modules.d.models import (
    AcceptanceDecision,
    ContributionCalculation,
    ContributionSnapshot,
    CourseRuleConfirmation,
    CourseRuleVersion,
    CourseTemplateApplication,
    CriterionResult,
    FormalOutcome,
    IntegrityCheck,
    Report,
    ReportSnapshot,
    Risk,
    RiskEvent,
    VerificationRun,
)
from app.modules.d.reporting import collect_project_facts

ALLOWED_LOCAL_DB_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", "postgres"})
FORBIDDEN_DB_SUBSTRINGS = ("railway", "supabase", "neon", "rds")
_CHINESE_RE = re.compile(r"[\u4e00-\u9fff]")

DEMO_PASSWORD = "GroupProof-Demo-2026!"
COLLEGE_NAME = "Macau University of Science and Technology (MUST)"
COURSE_CODE = "CS301-EN-DEMO"
COURSE_NAME = "Software Engineering (Fall 2026)"
COURSE_SEMESTER = "2026-Fall"
INVITE_CODE = "MUST-SE-2026-DEMO"
COURSE_PROJECT_NAME = "GroupProof"
NOVA_PROJECT_NAME = "Nova Analytics Hub"
INDEPENDENT_PROJECT_NAME = "Campus Route Planner"


def validate_local_database_url(raw_url: str | None = None) -> str:
    """Ensure DATABASE_URL points strictly to an isolated local database."""
    url = (raw_url or get_database_url()).strip()
    lowered = url.lower()
    for forbidden in FORBIDDEN_DB_SUBSTRINGS:
        if forbidden in lowered:
            raise RuntimeError(
                f"Refusing to run demo seed against non-local database URL containing {forbidden!r}."
            )
    parsed = urlsplit(url)
    host = (parsed.hostname or "").strip("[]").lower()
    if host not in ALLOWED_LOCAL_DB_HOSTS:
        raise RuntimeError(
            f"Refusing to run demo seed against host {host!r}; "
            f"allowed hosts: {sorted(ALLOWED_LOCAL_DB_HOSTS)}."
        )
    return url


def _assert_english(text: str, label: str) -> str:
    if _CHINESE_RE.search(text):
        raise ValueError(f"Non-English CJK character detected in {label}: {text[:80]!r}")
    return text


def _one(session: Session, model: type, *criteria: object) -> Any:
    return session.scalar(select(model).where(*criteria))


def _ensure_user(
    session: Session,
    *,
    username: str,
    name: str,
    email: str,
    global_role: str,
    requested_identity: str,
    student_id: str | None = None,
    github_username: str | None = None,
    feishu_account: str | None = None,
    avatar_color: str = "#dbeafe",
    now: datetime,
    password_hash: str,
) -> User:
    _assert_english(name, f"user.name:{username}")
    norm_username = normalize_username(username)
    norm_email = normalize_email(email)

    user = _one(session, User, User.username_normalized == norm_username)
    if user is None:
        user = _one(session, User, User.email == email)
    if user is None:
        user = User(
            id=uuid4(),
            username=username,
            username_normalized=norm_username,
            email=email,
        )
        session.add(user)

    user.username = username
    user.username_normalized = norm_username
    user.name = name
    user.email = email
    user.student_id = student_id
    user.college = COLLEGE_NAME
    user.github_username = github_username
    user.feishu_account = feishu_account
    user.global_role = global_role
    user.requested_identity = requested_identity
    user.preferred_locale = "en"
    user.status = "active"
    user.email_verified_at = user.email_verified_at or now
    user.avatar_color = avatar_color
    session.flush()

    binding = session.get(SchoolEmailBinding, user.id)
    if binding is None:
        binding = SchoolEmailBinding(user_id=user.id)
        session.add(binding)
    binding.school_email = email
    binding.school_email_normalized = norm_email
    binding.verified_at = binding.verified_at or now
    binding.verification_method = "documented_manual_review"
    binding.pending_school_email = None
    binding.pending_school_email_normalized = None
    session.flush()

    cred = session.get(PasswordCredential, user.id)
    if cred is None:
        cred = PasswordCredential(
            user_id=user.id,
            login_email=email,
            login_email_normalized=norm_email,
            password_hash=password_hash,
            password_algo="argon2id",
        )
        session.add(cred)
    else:
        cred.login_email = email
        cred.login_email_normalized = norm_email
        cred.password_hash = password_hash
        cred.password_algo = "argon2id"
    cred.login_email_verified_at = cred.login_email_verified_at or now
    session.flush()

    check = _one(
        session,
        AcademicIdentityCheck,
        AcademicIdentityCheck.user_id == user.id,
        AcademicIdentityCheck.superseded_at.is_(None),
        AcademicIdentityCheck.result == "passed",
    )
    if check is None:
        session.add(
            AcademicIdentityCheck(
                id=uuid4().hex,
                user_id=user.id,
                checked_fields=["name", "college", "school_email"],
                snapshot={"name": name, "email": email, "student_id": student_id},
                method="authorized_roster",
                result="passed",
                checked_by="seed_en_video_demo",
                checked_at=now,
            )
        )

    if requested_identity == "teacher":
        basis = review_basis(user, binding)
        approved = _one(
            session,
            TeacherApplication,
            TeacherApplication.user_id == user.id,
            TeacherApplication.status == "approved",
        )
        if approved is None:
            session.add(
                TeacherApplication(
                    id=uuid4().hex,
                    user_id=user.id,
                    application_version=user.lock_version,
                    snapshot=basis,
                    status="approved",
                    reviewed_at=now,
                    reason="Verified MUST faculty/TA demo account.",
                )
            )
        else:
            approved.snapshot = basis
            approved.reason = "Verified MUST faculty/TA demo account."
    session.flush()
    session.refresh(user)
    return user


def _ensure_github_identity(
    session: Session,
    user: User,
    github_user_id: int,
    login: str,
    now: datetime,
) -> None:
    ident = session.get(VerifiedGithubIdentity, user.id)
    if ident is None:
        conflict = _one(
            session, VerifiedGithubIdentity, VerifiedGithubIdentity.github_user_id == github_user_id
        )
        if conflict is None:
            session.add(
                VerifiedGithubIdentity(
                    user_id=user.id,
                    github_user_id=github_user_id,
                    login=login,
                    verified_at=now,
                )
            )
    else:
        ident.login = login

    link = session.get(GithubUserLink, user.id)
    norm_login = login.lower()
    if link is None:
        conflict_link = _one(session, GithubUserLink, GithubUserLink.login == norm_login)
        if conflict_link is None:
            session.add(GithubUserLink(user_id=user.id, login=norm_login))
    else:
        link.login = norm_login
    session.flush()


def _ensure_course(
    session: Session,
    teacher: User,
    ta: User,
    students: list[User],
    applicant: User,
    now: datetime,
) -> tuple[Course, BCourseRuleVersion, CourseRuleVersion]:
    formation_deadline = now + timedelta(days=14)
    project_deadline = now + timedelta(days=60)

    course = _one(
        session,
        Course,
        Course.code == COURSE_CODE,
        Course.semester == COURSE_SEMESTER,
    )
    if course is None:
        course = Course(
            id=uuid4(),
            owner_id=teacher.id,
            code=COURSE_CODE,
            name=COURSE_NAME,
            college=COLLEGE_NAME,
            semester=COURSE_SEMESTER,
            description=(
                "Capstone course practicing evidence-driven software engineering, "
                "task verification, and transparent contribution attribution."
            ),
            status="active",
            grouping_mode="free",
            min_group_size=2,
            max_group_size=6,
            formation_deadline=formation_deadline,
            project_deadline=project_deadline,
        )
        session.add(course)
    else:
        course.owner_id = teacher.id
        course.name = COURSE_NAME
        course.college = COLLEGE_NAME
        course.status = "active"
        course.grouping_mode = "free"
        course.min_group_size = 2
        course.max_group_size = 6
        course.formation_deadline = formation_deadline
        course.project_deadline = project_deadline
    session.flush()

    if session.get(CourseCodeRegistry, COURSE_CODE.lower()) is None:
        session.add(CourseCodeRegistry(code_key=COURSE_CODE.lower(), course_id=course.id))

    invite = session.get(CourseInvite, course.id)
    if invite is None:
        session.add(CourseInvite(course_id=course.id, code=INVITE_CODE, created_by=teacher.id))
    else:
        invite.code = INVITE_CODE
        invite.revoked_at = None

    if (
        _one(session, CourseLifecycleDecision, CourseLifecycleDecision.course_id == course.id)
        is None
    ):
        session.add(
            CourseLifecycleDecision(
                course_id=course.id,
                actor_id=teacher.id,
                version_no=0,
                action="create",
                reason="Created CS301 Fall 2026 English demo course.",
                before_json={},
                after_json={"status": "draft", "code": COURSE_CODE},
            )
        )
        session.add(
            CourseLifecycleDecision(
                course_id=course.id,
                actor_id=teacher.id,
                version_no=1,
                action="publish",
                reason="Opened course enrollment and team formation.",
                before_json={"status": "draft"},
                after_json={"status": "active"},
            )
        )

    teacher_perms = {key: True for key in ALL_PERMISSIONS}
    t_staff = session.get(CourseStaff, (course.id, teacher.id))
    if t_staff is None:
        session.add(
            CourseStaff(
                course_id=course.id,
                user_id=teacher.id,
                role="teacher",
                permissions=teacher_perms,
                joined_at=now - timedelta(days=30),
            )
        )
    else:
        t_staff.role = "teacher"
        t_staff.permissions = teacher_perms
        t_staff.left_at = None

    # TA assigned with default read-only permissions ({})
    ta_staff = session.get(CourseStaff, (course.id, ta.id))
    if ta_staff is None:
        session.add(
            CourseStaff(
                course_id=course.id,
                user_id=ta.id,
                role="ta",
                permissions={},
                joined_at=now - timedelta(days=28),
            )
        )
    else:
        ta_staff.role = "ta"
        ta_staff.permissions = {}
        ta_staff.left_at = None

    for member, role in [(teacher, "teacher"), (ta, "ta"), *[(stu, "student") for stu in students]]:
        cm = _one(
            session,
            CourseMember,
            CourseMember.course_id == course.id,
            CourseMember.user_id == member.id,
            CourseMember.left_at.is_(None),
        )
        if cm is None:
            session.add(
                CourseMember(
                    course_id=course.id,
                    user_id=member.id,
                    role=role,
                    status="active",
                    joined_at=now - timedelta(days=25),
                )
            )
        else:
            cm.role = role
            cm.status = "active"

    policy = session.get(BCourseJoinPolicy, course.id)
    if policy is None:
        session.add(
            BCourseJoinPolicy(
                course_id=course.id,
                mode="approval",
                whitelist_enabled=False,
                updated_by=teacher.id,
            )
        )
    else:
        policy.mode = "approval"
        policy.whitelist_enabled = False

    # Ensure applicant is NOT a course member yet and has 1 pending join request
    existing_app_cm = _one(
        session,
        CourseMember,
        CourseMember.course_id == course.id,
        CourseMember.user_id == applicant.id,
        CourseMember.left_at.is_(None),
    )
    if existing_app_cm is not None:
        existing_app_cm.left_at = now
        existing_app_cm.status = "left"

    join_req = _one(
        session,
        BCourseJoinRequest,
        BCourseJoinRequest.course_id == course.id,
        BCourseJoinRequest.user_id == applicant.id,
    )
    if join_req is None:
        join_req = BCourseJoinRequest(
            course_id=course.id,
            user_id=applicant.id,
            status="pending",
            message=(
                "Hi Prof. Chen, I transferred into CS301 Section A and would like to "
                "join the course and form a project team."
            ),
            created_at=now - timedelta(hours=6),
        )
        session.add(join_req)
        session.flush()

    source_key = f"b:course-join:{join_req.id}"
    action_item = _one(
        session,
        ActionItem,
        ActionItem.recipient_id == teacher.id,
        ActionItem.source_key == source_key,
    )
    if action_item is None:
        session.add(
            ActionItem(
                id=uuid4(),
                recipient_id=teacher.id,
                category="member",
                title=f"{applicant.name} requested to join {COURSE_NAME}",
                description=join_req.message or "Invite code approval request",
                status="pending",
                priority="medium",
                target_json={
                    "kind": "member_change",
                    "id": str(join_req.id),
                    "course_id": str(course.id),
                },
                source_key=source_key,
                created_at=now - timedelta(hours=6),
            )
        )

    milestone_templates = [
        {
            "title": "M1: Architecture & Baseline Freeze",
            "description": "Finalize domain modules, requirements baseline v1, and team plan.",
            "deadline": (now + timedelta(days=10)).isoformat(),
        },
        {
            "title": "M2: Core Implementation & Verification",
            "description": "Deliver modules A-D with GitHub/Feishu sync and formal evidence.",
            "deadline": (now + timedelta(days=30)).isoformat(),
        },
        {
            "title": "M3: Contribution v2 & Final Report",
            "description": "Complete 2-step acceptance, Contribution v2 audit, and 7-chapter report.",
            "deadline": (now + timedelta(days=55)).isoformat(),
        },
    ]
    tpl = session.get(BCourseProjectTemplate, course.id)
    if tpl is None:
        session.add(
            BCourseProjectTemplate(
                course_id=course.id,
                milestones=milestone_templates,
                updated_by=teacher.id,
                lock_version=1,
            )
        )
    else:
        tpl.milestones = milestone_templates

    b_rule = _one(
        session,
        BCourseRuleVersion,
        BCourseRuleVersion.course_id == course.id,
        BCourseRuleVersion.version_no == 1,
    )
    rules_payload = {
        "grouping_mode": "free",
        "min_group_size": 2,
        "max_group_size": 6,
        "formation_deadline": formation_deadline.isoformat(),
        "post_deadline_policy": "teacher_approval",
        "allow_cross_group_transfer": True,
        "project_deadline": project_deadline.isoformat(),
        "milestone_template": [
            {
                "title": m["title"],
                "description": m["description"],
                "deadline": m["deadline"],
                "weight": w,
            }
            for m, w in zip(milestone_templates, (30, 40, 30), strict=True)
        ],
        "require_baseline_review": True,
        "require_plan_review": True,
        "auto_contribution": True,
        "contribution_weights": {
            "task_weight": 50,
            "verification_weight": 30,
            "collaboration_weight": 20,
        },
        "appeal_window_days": 7,
        "required_deliverables": [
            "Architecture Spec (SHA-256 verified)",
            "7-Chapter Final Engineering Report",
        ],
        "final_presentation": True,
    }
    if b_rule is None:
        b_rule = BCourseRuleVersion(
            course_id=course.id,
            version_no=1,
            status="published",
            rules_json=rules_payload,
            change_summary="Published Fall 2026 grouping rules (2-6 members) and 3 milestones.",
            published_by=teacher.id,
            published_at=now - timedelta(days=25),
        )
        session.add(b_rule)

    d_rule = _one(
        session,
        CourseRuleVersion,
        CourseRuleVersion.course_id == course.id,
        CourseRuleVersion.version_no == 1,
    )
    if d_rule is None:
        d_rule = CourseRuleVersion(
            course_id=course.id,
            version_no=1,
            actor_id=teacher.id,
            reason="Initial Fall 2026 course rules and milestone template.",
            rules={
                "settings": {
                    "name": COURSE_NAME,
                    "grouping_mode": "free",
                    "min_group_size": 2,
                    "max_group_size": 6,
                    "formation_deadline": formation_deadline.isoformat(),
                    "project_deadline": project_deadline.isoformat(),
                },
                "template": {
                    "milestones": [
                        {
                            "name": m["title"],
                            "required_materials": ["Verified Evidence", "Milestone Deliverable"],
                            "weight": w,
                        }
                        for m, w in zip(milestone_templates, (30, 40, 30), strict=True)
                    ]
                },
                "b_rule_version_no": 1,
            },
            effective_at=now - timedelta(days=25),
        )
        session.add(d_rule)

    ann = _one(
        session,
        BCourseAnnouncement,
        BCourseAnnouncement.course_id == course.id,
        BCourseAnnouncement.title == "Welcome to CS301 Software Engineering (Fall 2026)",
    )
    if ann is None:
        session.add(
            BCourseAnnouncement(
                course_id=course.id,
                title="Welcome to CS301 Software Engineering (Fall 2026)",
                content=(
                    "Teams of 2-6 students should freeze their Requirements Baseline v1 before "
                    "M1 and link GitHub & Feishu repositories for transparent verification. "
                    "Remember: code commits and chat messages carry 0% direct weight in "
                    "Contribution v2; only verified task weights and cross-task splits count."
                ),
                priority="important",
                is_pinned=True,
                status="published",
                published_by=teacher.id,
                published_at=now - timedelta(days=20),
            )
        )

    session.flush()
    return course, b_rule, d_rule


def _ensure_group(
    session: Session,
    *,
    course: Course,
    name: str,
    direction: str,
    leader: User,
    members: list[User],
) -> ProjectGroup:
    group = _one(
        session,
        ProjectGroup,
        ProjectGroup.course_id == course.id,
        ProjectGroup.name == name,
    )
    if group is None:
        group = ProjectGroup(
            course_id=course.id,
            leader_id=leader.id,
            name=name,
            direction=direction,
            roster_frozen=False,
        )
        session.add(group)
        session.flush()
    else:
        group.leader_id = leader.id
        group.direction = direction

    for person in members:
        gm = _one(
            session,
            GroupMember,
            GroupMember.group_id == group.id,
            GroupMember.user_id == person.id,
            GroupMember.left_at.is_(None),
        )
        role = "leader" if person.id == leader.id else "member"
        if gm is None:
            session.add(GroupMember(group_id=group.id, user_id=person.id, role=role))
        else:
            gm.role = role
    session.flush()
    return group


def _ensure_project_members(
    session: Session, project: Project, leader: User, members: list[User]
) -> None:
    for person in members:
        pm = _one(
            session,
            ProjectMember,
            ProjectMember.project_id == project.id,
            ProjectMember.user_id == person.id,
            ProjectMember.left_at.is_(None),
        )
        role = "leader" if person.id == leader.id else "member"
        if pm is None:
            session.add(ProjectMember(project_id=project.id, user_id=person.id, role=role))
        else:
            pm.role = role
    session.flush()


def _seed_nova_project(
    session: Session,
    course: Course,
    nova_group: ProjectGroup,
    nova1: User,
    nova2: User,
    d_rule: CourseRuleVersion,
    now: datetime,
) -> Project:
    proj = _one(session, Project, Project.group_id == nova_group.id)
    if proj is None:
        proj = Project(
            course_id=course.id,
            group_id=nova_group.id,
            name=NOVA_PROJECT_NAME,
            description=(
                "Course learning telemetry dashboard and peer code review tracker "
                "built by Team Nova."
            ),
            project_type="web",
            language="en",
            visibility="course",
            setup_status="frozen",
            setup_step=3,
            lifecycle="active",
            final_deadline=course.project_deadline,
        )
        session.add(proj)
        session.flush()

    _ensure_project_members(session, proj, nova1, [nova1, nova2])
    if session.get(BProjectSchedule, proj.id) is None:
        session.add(
            BProjectSchedule(project_id=proj.id, start_date=(now - timedelta(days=20)).date())
        )
    if (
        _one(session, CourseTemplateApplication, CourseTemplateApplication.project_id == proj.id)
        is None
    ):
        session.add(
            CourseTemplateApplication(
                project_id=proj.id,
                version_id=d_rule.id,
                template=d_rule.rules.get("template", {}),
            )
        )

    mod = _one(
        session,
        FunctionalModule,
        FunctionalModule.project_id == proj.id,
        FunctionalModule.name == "Telemetry Pipeline",
    )
    if mod is None:
        mod = FunctionalModule(
            project_id=proj.id,
            owner_id=nova1.id,
            name="Telemetry Pipeline",
            description="Ingest and visualize course quiz and peer review metrics.",
            core=True,
            progress_percent=50,
            sort_order=1,
        )
        session.add(mod)
        session.flush()

    ms = _one(
        session,
        Milestone,
        Milestone.project_id == proj.id,
        Milestone.title == "M1: Telemetry MVP",
    )
    if ms is None:
        ms = Milestone(
            project_id=proj.id,
            title="M1: Telemetry MVP",
            description="Deliver initial dashboard charts.",
            deadline=now + timedelta(days=18),
            status="in_progress",
            progress_percent=50,
            sort_order=1,
        )
        session.add(ms)
        session.flush()

    for title, status, pct, assignee in (
        ("Design telemetry schema", "completed", 100, nova1),
        ("Implement peer review chart", "in_progress", 40, nova2),
    ):
        task = _one(session, Task, Task.project_id == proj.id, Task.title == title)
        if task is None:
            task = Task(
                project_id=proj.id,
                module_id=mod.id,
                created_by=nova1.id,
                title=title,
                description=f"Team Nova task: {title}.",
                priority="medium",
                weight=Decimal("2.000"),
                status=status,
                progress_percent=pct,
                started_at=now - timedelta(days=7),
                completed_at=(now - timedelta(days=2)) if status == "completed" else None,
            )
            session.add(task)
            session.flush()
            session.add(TaskAssignee(task_id=task.id, user_id=assignee.id, role="responsible"))
            session.add(TaskMilestone(task_id=task.id, milestone_id=ms.id))
    session.flush()
    return proj


def _seed_independent_project(session: Session, lead: User, now: datetime) -> Project:
    proj = _one(
        session,
        Project,
        Project.name == INDEPENDENT_PROJECT_NAME,
        Project.course_id.is_(None),
    )
    if proj is None:
        proj = Project(
            course_id=None,
            group_id=None,
            name=INDEPENDENT_PROJECT_NAME,
            description=(
                "Interactive MUST campus shuttle and accessible walkway route planner "
                "ready to attach into a course via Attach-to-Course sync."
            ),
            project_type="web",
            language="en",
            visibility="members",
            setup_status="frozen",
            setup_step=3,
            lifecycle="active",
            final_deadline=now + timedelta(days=45),
        )
        session.add(proj)
        session.flush()
    _ensure_project_members(session, proj, lead, [lead])

    if session.get(BProjectSchedule, proj.id) is None:
        session.add(
            BProjectSchedule(project_id=proj.id, start_date=(now - timedelta(days=12)).date())
        )

    mod1 = _one(
        session,
        FunctionalModule,
        FunctionalModule.project_id == proj.id,
        FunctionalModule.name == "Campus Graph Engine",
    )
    if mod1 is None:
        mod1 = FunctionalModule(
            project_id=proj.id,
            owner_id=lead.id,
            name="Campus Graph Engine",
            description="Shortest-path routing with wheelchair accessibility weights.",
            core=True,
            progress_percent=100,
            sort_order=1,
        )
        session.add(mod1)
        session.flush()
    if session.get(BModuleMeta, mod1.id) is None:
        session.add(
            BModuleMeta(
                module_id=mod1.id, project_id=proj.id, origin="manual", edited_by_human=True
            )
        )

    mod2 = _one(
        session,
        FunctionalModule,
        FunctionalModule.project_id == proj.id,
        FunctionalModule.name == "Shuttle ETA UI",
    )
    if mod2 is None:
        mod2 = FunctionalModule(
            project_id=proj.id,
            owner_id=lead.id,
            name="Shuttle ETA UI",
            description="Live stop schedule cards and route preview map.",
            core=True,
            progress_percent=45,
            sort_order=2,
        )
        session.add(mod2)
        session.flush()
    if session.get(BModuleMeta, mod2.id) is None:
        session.add(
            BModuleMeta(
                module_id=mod2.id, project_id=proj.id, origin="manual", edited_by_human=True
            )
        )

    req1 = _one(
        session,
        Requirement,
        Requirement.project_id == proj.id,
        Requirement.title == "Compute step-free walking routes across MUST blocks",
    )
    if req1 is None:
        req1 = Requirement(
            project_id=proj.id,
            module_id=mod1.id,
            title="Compute step-free walking routes across MUST blocks",
            description="Avoid stairs when accessibility mode is toggled.",
            priority="high",
            status="confirmed",
            source_summary="Independent project specification",
            created_by=lead.id,
        )
        session.add(req1)
        session.flush()
    if session.get(BRequirementCode, req1.id) is None:
        session.add(BRequirementCode(requirement_id=req1.id, project_id=proj.id, seq=1))
    if session.get(BRequirementMeta, req1.id) is None:
        session.add(
            BRequirementMeta(
                requirement_id=req1.id,
                project_id=proj.id,
                origin="manual",
                edited_by_human=True,
            )
        )

    ms1 = _one(
        session,
        Milestone,
        Milestone.project_id == proj.id,
        Milestone.title == "Phase 1: Routing Core",
    )
    if ms1 is None:
        ms1 = Milestone(
            project_id=proj.id,
            title="Phase 1: Routing Core",
            description="Complete Dijkstra campus graph and shuttle ETA endpoint.",
            deadline=now + timedelta(days=20),
            status="in_progress",
            progress_percent=55,
            sort_order=1,
        )
        session.add(ms1)
        session.flush()

    ind_tasks = [
        ("Build MUST campus node & edge dataset", mod1, "completed", 100, Decimal("2.000")),
        ("Implement step-free pathfinder API", mod1, "in_progress", 60, Decimal("3.000")),
        ("Render interactive route map overlay", mod2, "in_progress", 30, Decimal("2.000")),
    ]
    created_tasks: list[Task] = []
    for idx, (title, mod, status, pct, weight) in enumerate(ind_tasks, start=1):
        task = _one(session, Task, Task.project_id == proj.id, Task.title == title)
        if task is None:
            task = Task(
                project_id=proj.id,
                module_id=mod.id,
                created_by=lead.id,
                title=title,
                description=f"Independent project task: {title}.",
                priority="high" if idx == 1 else "medium",
                weight=weight,
                status=status,
                progress_percent=pct,
                started_at=now - timedelta(days=8),
                completed_at=(now - timedelta(days=3)) if status == "completed" else None,
            )
            session.add(task)
            session.flush()
            session.add(TaskAssignee(task_id=task.id, user_id=lead.id, role="responsible"))
            session.add(TaskRequirement(task_id=task.id, requirement_id=req1.id))
            session.add(TaskMilestone(task_id=task.id, milestone_id=ms1.id))
            session.add(
                AcceptanceCriterion(
                    task_id=task.id,
                    criterion_key="AC-1",
                    text=f"Verify {title.lower()} passes integration tests.",
                    weight=1,
                    sort_order=1,
                )
            )
        if session.get(BTaskMeta, task.id) is None:
            session.add(
                BTaskMeta(
                    task_id=task.id,
                    project_id=proj.id,
                    seq=idx,
                    content_version=1,
                    origin="manual",
                )
            )
        created_tasks.append(task)

    if session.get(BProjectCounter, proj.id) is None:
        session.add(BProjectCounter(project_id=proj.id, requirement_seq=1, task_seq=3))

    if _one(session, BaselineVersion, BaselineVersion.project_id == proj.id) is None:
        bv = BaselineVersion(
            project_id=proj.id,
            version_no=1,
            created_by=lead.id,
            status="frozen",
            snapshot_json={"requirements": [str(req1.id)]},
            confirmed_at=now - timedelta(days=10),
            frozen_at=now - timedelta(days=10),
        )
        session.add(bv)
        session.flush()
        session.add(
            BaselineConfirmation(
                baseline_version_id=bv.id,
                user_id=lead.id,
                status="confirmed",
                comment="Baseline confirmed by project owner.",
                confirmed_at=now - timedelta(days=10),
            )
        )

    if _one(session, PlanVersion, PlanVersion.project_id == proj.id) is None:
        pv = PlanVersion(
            project_id=proj.id,
            version_no=1,
            created_by=lead.id,
            status="frozen",
            snapshot_json={
                "tasks": [str(t.id) for t in created_tasks],
                "milestones": [str(ms1.id)],
            },
            confirmed_at=now - timedelta(days=9),
            frozen_at=now - timedelta(days=9),
        )
        session.add(pv)
        session.flush()
        pc = PlanConfirmation(
            plan_version_id=pv.id,
            user_id=lead.id,
            status="confirmed",
            comment="Initial plan frozen.",
            confirmed_at=now - timedelta(days=9),
        )
        session.add(pc)
        session.flush()
        session.add(
            BPlanConfirmationSnapshot(
                confirmation_id=pc.id,
                task_versions={str(t.id): 1 for t in created_tasks},
            )
        )

    session.flush()
    return proj


def _ensure_project_file_and_receipt(
    session: Session,
    project: Project,
    lead: User,
    now: datetime,
) -> tuple[LogicalFile, FileVersion, bytes]:
    filename = "GroupProof_Architecture_Spec_v1.md"
    file_bytes = (
        b"# GroupProof Architecture Specification (v1.0)\n\n"
        b"## 1. Domain Boundaries\n"
        b"- Module A: Authentication, GitHub App & OAuth Sync, Feishu Insights, Storage.\n"
        b"- Module B: Course Lifecycle, Team Plaza, Planning Baseline, Teacher 5-Hub.\n"
        b"- Module C: Task Tree Execution, Immutable Evidence Chain, Versioned Files.\n"
        b"- Module D: Two-Step Verification, Contribution v2, 7-Chapter Final Reports.\n\n"
        b"## 2. Contribution v2 Invariant\n"
        b"Formal shares use task_weight * cross_task_equal_split; commits & chat carry 0%.\n"
    )
    digest = hashlib.sha256(file_bytes).hexdigest()

    logical = _one(
        session,
        LogicalFile,
        LogicalFile.project_id == project.id,
        LogicalFile.name_key == filename.casefold(),
    )
    if logical is not None:
        ver = _one(
            session,
            FileVersion,
            FileVersion.file_id == logical.id,
            FileVersion.version_no == 1,
        )
        if ver is not None:
            return logical, ver, file_bytes

    receipt_id = uuid4()
    object_id = write_pg_lob_bytes(session, receipt_id, filename, file_bytes)
    receipt = UploadReceipt(
        id=receipt_id,
        scope="project",
        scope_id=project.id,
        actor_id=lead.id,
        provider=PG_LOB_PROVIDER,
        bucket=PG_LOB_BUCKET,
        object_id=object_id,
        filename=filename,
        declared_mime="text/markdown",
        declared_size=len(file_bytes),
        status="completed",
        content_hash=digest,
        size_bytes=len(file_bytes),
        mime_type="text/markdown",
        revision=f"sha256:{digest}",
        scan_status="clean",
        created_at=now - timedelta(days=12),
        upload_expires_at=now + timedelta(hours=24),
        completed_at=now - timedelta(days=12),
    )
    session.add(receipt)
    session.flush()

    logical = LogicalFile(
        id=uuid4(),
        project_id=project.id,
        name=filename,
        name_key=filename.casefold(),
        category="documents",
        latest_version_no=1,
        official_version_no=1,
        created_by=lead.id,
        lock_version=1,
    )
    session.add(logical)
    session.flush()

    ver = FileVersion(
        id=uuid4(),
        file_id=logical.id,
        version_no=1,
        receipt_id=receipt.id,
        storage_provider=PG_LOB_PROVIDER,
        storage_object_id=object_id,
        storage_revision=f"sha256:{digest}",
        content_hash=digest,
        original_name=filename,
        extension="md",
        mime_type="text/markdown",
        size_bytes=len(file_bytes),
        uploaded_by=lead.id,
    )
    session.add(ver)
    session.flush()

    session.add(
        FileDecision(
            id=uuid4(),
            file_id=logical.id,
            version_id=ver.id,
            actor_id=lead.id,
            action="created",
            reason="Uploaded GroupProof architecture specification v1.",
            resulting_lock_version=0,
            previous_official_version_no=None,
        )
    )
    session.add(
        FileDecision(
            id=uuid4(),
            file_id=logical.id,
            version_id=ver.id,
            actor_id=lead.id,
            action="designated",
            reason="Designated v1 as official architecture reference.",
            resulting_lock_version=1,
            previous_official_version_no=None,
        )
    )
    session.flush()
    return logical, ver, file_bytes


def _seed_github_and_summaries(
    session: Session,
    project: Project,
    alpha_members: list[User],
    tasks: list[Task],
    now: datetime,
) -> list[GithubActivity]:
    lead, dev1, dev2, dev3 = alpha_members
    link = _one(
        session,
        GithubRepoLink,
        GithubRepoLink.project_id == project.id,
        GithubRepoLink.owner == "ZZJ1977",
        GithubRepoLink.repo == "groupproof",
    )
    if link is None:
        link = GithubRepoLink(
            id=uuid4(),
            project_id=project.id,
            owner="ZZJ1977",
            repo="groupproof",
            installation_id=55001234,
            default_branch="main",
            linked_by_id=lead.id,
            linked_at=now - timedelta(days=24),
            last_synced_at=now - timedelta(hours=1),
        )
        session.add(link)
        session.flush()
    else:
        link.last_synced_at = now - timedelta(hours=1)

    specs: list[dict[str, Any]] = [
        {
            "kind": "commit",
            "external_id": "a101b202c303d404e505f606a707b808c909d001",
            "title": "feat(auth): enforce Argon2id session CSRF & OIDC state binding (#T-001)",
            "summary": "Implemented Argon2id password verification, HttpOnly cookie rotation, and OIDC state checks.",
            "state": None,
            "author": lead,
            "login": "ZZJ1977",
            "gh_uid": 99000101,
            "days_ago": 18,
            "adds": 320,
            "dels": 45,
            "files": [
                {
                    "path": "services/api/app/auth/services/sessions.py",
                    "status": "modified",
                    "additions": 210,
                    "deletions": 30,
                },
                {
                    "path": "services/api/app/auth/routers/auth.py",
                    "status": "modified",
                    "additions": 110,
                    "deletions": 15,
                },
            ],
            "ai": {
                "headline": "Hardens Argon2id session lifecycle and CSRF validation",
                "implementation": "Adds constant-time CSRF verification and server-side session revocation checks in auth routers.",
                "impact": "Protects all authenticated student and teacher API routes against session replay.",
                "verification": ["Session rotation unit tests pass", "CSRF mismatch returns 403"],
                "risks": ["Ensure cookie SameSite policy matches reverse proxy origin"],
                "evidence_quote": "feat(auth): enforce Argon2id session CSRF & OIDC state binding",
                "confidence": 0.94,
            },
        },
        {
            "kind": "commit",
            "external_id": "b202c303d404e505f606a707b808c909d001e002",
            "title": "feat(github): sync multi-branch commits & PR metadata (#T-002)",
            "summary": "Added read-only GitHub App sync worker for commits, PRs, and CI run states.",
            "state": None,
            "author": lead,
            "login": "ZZJ1977",
            "gh_uid": 99000101,
            "days_ago": 14,
            "adds": 275,
            "dels": 28,
            "files": [
                {
                    "path": "services/api/app/modules/a/github_activity.py",
                    "status": "modified",
                    "additions": 195,
                    "deletions": 20,
                },
                {
                    "path": "services/api/app/modules/a/github_auto_sync.py",
                    "status": "added",
                    "additions": 80,
                    "deletions": 8,
                },
            ],
            "ai": {
                "headline": "Implements read-only GitHub activity and commit diff ingestion",
                "implementation": "Synchronizes commits, pull requests, and workflow runs with author resolution via VerifiedGithubIdentity.",
                "impact": "Provides immutable engineering activity records for evidence linking.",
                "verification": ["Author attribution maps verified GitHub logins to team members"],
                "risks": ["Rate-limit backoff required on large repositories"],
                "evidence_quote": "feat(github): sync multi-branch commits & PR metadata",
                "confidence": 0.92,
            },
        },
        {
            "kind": "commit",
            "external_id": "c303d404e505f606a707b808c909d001e002f003",
            "title": "feat(teacher): build Teacher 5-Hub MorphNav & join approval queue (#T-003)",
            "summary": "Delivered TeacherClassLayout 5-Hub navigation with live pending approval badge.",
            "state": None,
            "author": dev1,
            "login": "zhengyuantai",
            "gh_uid": 99000102,
            "days_ago": 12,
            "adds": 390,
            "dels": 64,
            "files": [
                {
                    "path": "teacher/components/TeacherClassLayout.tsx",
                    "status": "modified",
                    "additions": 240,
                    "deletions": 40,
                },
                {
                    "path": "services/api/app/modules/b/teacher_actions_service.py",
                    "status": "modified",
                    "additions": 150,
                    "deletions": 24,
                },
            ],
            "ai": {
                "headline": "Delivers Teacher 5-Hub workspace and approval badge telemetry",
                "implementation": "Aggregates pending course join requests, membership changes, and overdue milestones into MorphNav badges.",
                "impact": "Gives instructors a unified triage hub across all course operations.",
                "verification": ["MorphNav badge updates accurately on pending join requests"],
                "risks": ["Cache invalidation needed after batch approval actions"],
                "evidence_quote": "feat(teacher): build Teacher 5-Hub MorphNav & join approval queue",
                "confidence": 0.91,
            },
        },
        {
            "kind": "commit",
            "external_id": "d404e505f606a707b808c909d001e002f003a004",
            "title": "feat(evidence): enforce immutable snapshots & criterion links (#T-004)",
            "summary": "Implemented EvidenceSourceSnapshot capture and criterion coverage enforcement.",
            "state": None,
            "author": dev2,
            "login": "yangkaijing",
            "gh_uid": 99000103,
            "days_ago": 10,
            "adds": 340,
            "dels": 32,
            "files": [
                {
                    "path": "services/api/app/modules/c/evidence_service.py",
                    "status": "modified",
                    "additions": 220,
                    "deletions": 18,
                },
                {
                    "path": "services/api/app/modules/c/files_service.py",
                    "status": "modified",
                    "additions": 120,
                    "deletions": 14,
                },
            ],
            "ai": {
                "headline": "Enforces append-only evidence source snapshots and voiding",
                "implementation": "Captures SHA-256 content hashes on candidate creation and propagates source change invalidation.",
                "impact": "Guarantees formal evidence remains verifiable against upstream commits and files.",
                "verification": ["Withdrawing formal evidence voids stale verification runs"],
                "risks": ["Check constraint prevents adopting without mapped criteria"],
                "evidence_quote": "feat(evidence): enforce immutable snapshots & criterion links",
                "confidence": 0.95,
            },
        },
        {
            "kind": "commit",
            "external_id": "e505f606a707b808c909d001e002f003a004b005",
            "title": "feat(d): add Contribution v2 cross-task equal split & 5-dim analytics (#T-005)",
            "summary": "Implemented formal-task-weight-cross-task-equal-split-v2 with 0% commit/chat weight.",
            "state": None,
            "author": dev3,
            "login": "linxingyu",
            "gh_uid": 99000104,
            "days_ago": 7,
            "adds": 410,
            "dels": 52,
            "files": [
                {
                    "path": "services/api/app/modules/d/contribution.py",
                    "status": "modified",
                    "additions": 260,
                    "deletions": 30,
                },
                {
                    "path": "student/review/contribution-analytics.ts",
                    "status": "modified",
                    "additions": 150,
                    "deletions": 22,
                },
            ],
            "ai": {
                "headline": "Implements Contribution v2 formula with zero commit-spam weight",
                "implementation": "Combines FormalOutcome task weights with cross-task code attribution while keeping raw commits and chat at 0%.",
                "impact": "Prevents gaming via trivial commits while recognizing genuine cross-task engineering.",
                "verification": ["Shares sum deterministically to 100.0000% via largest remainder"],
                "risks": ["Snapshots mark stale automatically when task lock_version increments"],
                "evidence_quote": "feat(d): add Contribution v2 cross-task equal split & 5-dim analytics",
                "confidence": 0.96,
            },
        },
        {
            "kind": "commit",
            "external_id": "f606a707b808c909d001e002f003a004b005c006",
            "title": "feat(attach): support Attach-to-Course sync for standalone projects (#T-006)",
            "summary": "Added idempotent attach-course endpoint preserving tasks, evidence, and integrations.",
            "state": None,
            "author": lead,
            "login": "ZZJ1977",
            "gh_uid": 99000101,
            "days_ago": 3,
            "adds": 245,
            "dels": 19,
            "files": [
                {
                    "path": "services/api/app/modules/b/projects_service.py",
                    "status": "modified",
                    "additions": 165,
                    "deletions": 11,
                },
                {
                    "path": "student/projects/AttachCourseControl.tsx",
                    "status": "added",
                    "additions": 80,
                    "deletions": 8,
                },
            ],
            "ai": {
                "headline": "Enables standalone projects to attach into active courses seamlessly",
                "implementation": "Links standalone project and eligible teammates into a course group under row locks.",
                "impact": "Allows early student prototypes to transition into graded coursework without re-entry.",
                "verification": ["Audit event emitted on successful course attachment"],
                "risks": ["Rejects attach if leader already owns a project in target course"],
                "evidence_quote": "feat(attach): support Attach-to-Course sync for standalone projects",
                "confidence": 0.93,
            },
        },
        {
            "kind": "pull_request",
            "external_id": "101",
            "title": "PR #101: Complete Auth, GitHub & Feishu Sync Pipelines",
            "summary": "Merged milestone M1 pull request covering OIDC auth, GitHub sync, and Feishu bot read-only archive.",
            "state": "merged",
            "author": lead,
            "login": "ZZJ1977",
            "gh_uid": 99000101,
            "days_ago": 13,
            "adds": 595,
            "dels": 73,
            "files": [],
            "ai": None,
        },
        {
            "kind": "pull_request",
            "external_id": "102",
            "title": "PR #102: Evidence Chain, Two-Step Verification & Contribution v2",
            "summary": "Merged milestone M2 pull request implementing formal evidence adoption, AI verification, and Contribution v2.",
            "state": "merged",
            "author": dev3,
            "login": "linxingyu",
            "gh_uid": 99000104,
            "days_ago": 6,
            "adds": 750,
            "dels": 84,
            "files": [],
            "ai": None,
        },
        {
            "kind": "ci_run",
            "external_id": "9001001",
            "title": "CI #48: Full Backend Pytest & Frontend Build Checks (success)",
            "summary": "main f606a70 push - all 6 CI gates green",
            "state": "success",
            "author": dev2,
            "login": "yangkaijing",
            "gh_uid": 99000103,
            "days_ago": 2,
            "adds": 0,
            "dels": 0,
            "files": [],
            "ai": None,
        },
    ]

    rows: list[GithubActivity] = []
    for spec in specs:
        author: User = spec["author"]
        occurred = now - timedelta(days=spec["days_ago"])
        detail: dict[str, Any] = {
            "additions": spec["adds"],
            "deletions": spec["dels"],
            "stats": {
                "additions": spec["adds"],
                "deletions": spec["dels"],
                "total": spec["adds"] + spec["dels"],
            },
            "files_fetched": True,
            "files_truncated": False,
            "_github_actor_account_id": str(spec["gh_uid"]),
        }
        if spec["files"]:
            detail["files"] = spec["files"]
            detail["changed_files"] = len(spec["files"])
        if spec["kind"] == "pull_request":
            detail["number"] = int(spec["external_id"])
            detail["merged"] = spec["state"] == "merged"
        if spec["kind"] == "ci_run":
            detail["run_number"] = 48
            detail["head_branch"] = "main"

        row = _one(
            session,
            GithubActivity,
            GithubActivity.link_id == link.id,
            GithubActivity.kind == spec["kind"],
            GithubActivity.external_id == spec["external_id"],
        )
        revision = hashlib.sha256(
            f"{spec['kind']}:{spec['external_id']}:{spec['title']}".encode()
        ).hexdigest()
        url = (
            f"https://github.com/ZZJ1977/groupproof/commit/{spec['external_id']}"
            if spec["kind"] == "commit"
            else (
                f"https://github.com/ZZJ1977/groupproof/pull/{spec['external_id']}"
                if spec["kind"] == "pull_request"
                else f"https://github.com/ZZJ1977/groupproof/actions/runs/{spec['external_id']}"
            )
        )
        if row is None:
            row = GithubActivity(
                id=uuid4(),
                project_id=project.id,
                link_id=link.id,
                kind=spec["kind"],
                external_id=spec["external_id"],
                title=spec["title"],
                summary=spec["summary"],
                state=spec["state"],
                author_login=spec["login"],
                author_name=author.name,
                author_email=author.email,
                author_user_id=author.id,
                url=url,
                detail=detail,
                revision=revision,
                occurred_at=occurred,
                deleted=False,
            )
            session.add(row)
            session.flush()
        else:
            row.title = spec["title"]
            row.summary = spec["summary"]
            row.state = spec["state"]
            row.author_login = spec["login"]
            row.author_name = author.name
            row.author_email = author.email
            row.author_user_id = author.id
            row.detail = detail
            row.revision = revision
            session.flush()

        rows.append(row)

        if spec["ai"] is not None:
            ai_spec = spec["ai"]
            summary_input = build_gh_summary_input(row)
            digest = gh_summary_input_hash(summary_input)
            summary_row = _one(
                session,
                ActivitySummary,
                ActivitySummary.source_type == "github",
                ActivitySummary.source_id == row.id,
                ActivitySummary.prompt_version == GH_SUMMARY_PROMPT_VERSION,
            )
            result_json = {
                "provider": "openrouter",
                "is_placeholder": False,
                "needs_human_review": True,
                "headline": ai_spec["headline"],
                "implementation": ai_spec["implementation"],
                "impact": ai_spec["impact"],
                "verification": ai_spec["verification"],
                "risks": ai_spec["risks"],
                "evidence": [{"source": "title", "quote": ai_spec["evidence_quote"]}],
                "confidence": ai_spec["confidence"],
                "insufficient_context": [],
            }
            if summary_row is None:
                session.add(
                    ActivitySummary(
                        id=uuid4(),
                        project_id=project.id,
                        source_type="github",
                        source_id=row.id,
                        source_revision=row.revision,
                        prompt_version=GH_SUMMARY_PROMPT_VERSION,
                        input_hash=digest,
                        status="ready",
                        result_json=result_json,
                        provider="openrouter",
                        model="deepseek/deepseek-v3.2",
                        is_placeholder=False,
                        needs_human_review=True,
                        generated_at=occurred + timedelta(minutes=5),
                    )
                )
            else:
                summary_row.source_revision = row.revision
                summary_row.input_hash = digest
                summary_row.status = "ready"
                summary_row.result_json = result_json
                summary_row.provider = "openrouter"
                summary_row.model = "deepseek/deepseek-v3.2"
                summary_row.is_placeholder = False

    # Link first 6 commits cleanly in c_activity_records as candidate/adopted later
    session.flush()
    return rows


def _seed_feishu_and_insights(
    session: Session,
    project: Project,
    alpha_members: list[User],
    now: datetime,
) -> list[FeishuMessage]:
    lead, dev1, dev2, dev3 = alpha_members
    chat_id = "oc_en_demo_groupproof_alpha"
    if (
        _one(
            session,
            FeishuChatLink,
            FeishuChatLink.project_id == project.id,
            FeishuChatLink.chat_id == chat_id,
        )
        is None
    ):
        session.add(
            FeishuChatLink(
                id=uuid4(),
                project_id=project.id,
                chat_id=chat_id,
                linked_by_id=lead.id,
                linked_at=now - timedelta(days=23),
            )
        )

    msg_specs = [
        (
            "om_en_msg_01",
            lead,
            21,
            "Team Alpha kickoff: Zijie owns Module A (Auth & Integrations), Yuantai owns Module B (Courses & 5-Hub), Kaijing owns Module C (Tasks & Evidence), Xingyu owns Module D (Verification & Contribution v2). Please confirm.",
        ),
        (
            "om_en_msg_02",
            dev1,
            21,
            "Confirmed. I will lock Course Rules & Teacher 5-Hub MorphNav contracts before Friday.",
        ),
        (
            "om_en_msg_03",
            dev2,
            20,
            "Confirmed. Task Tree, Kanban, and List will share one Task persistence model and immutable evidence snapshots.",
        ),
        (
            "om_en_msg_04",
            dev3,
            20,
            "Confirmed. Two-step verification (AI check + human share sign-off) and Contribution v2 (0% commit/chat weight) are clear.",
        ),
        (
            "om_en_msg_05",
            lead,
            14,
            "Architecture decision: use OpenRouter dual-model routing (DeepSeek V3.2 for code/report authoring and Gemini 2.5 Flash for fast verification) with a_ai_usage_events telemetry.",
        ),
        (
            "om_en_msg_06",
            dev2,
            13,
            "Agreed. Also uploaded GroupProof_Architecture_Spec_v1.md with SHA-256 checksum and designated v1 as official.",
        ),
        (
            "om_en_msg_07",
            dev3,
            8,
            "Contribution v2 engine passed largest-remainder 100.0000% sum check across all 4 Alpha members and excludes lockfiles/merge commits.",
        ),
        (
            "om_en_msg_08",
            dev1,
            4,
            "Teacher 5-Hub Approvals badge and Ungrouped Pool filters are verified end-to-end against CS301-EN-DEMO.",
        ),
    ]

    messages: list[FeishuMessage] = []
    for msg_id, sender, days_ago, text_body in msg_specs:
        _assert_english(text_body, f"feishu:{msg_id}")
        chash = hashlib.sha256(text_body.encode("utf-8")).hexdigest()
        occurred = now - timedelta(days=days_ago)
        row = _one(
            session,
            FeishuMessage,
            FeishuMessage.project_id == project.id,
            FeishuMessage.message_id == msg_id,
        )
        if row is None:
            row = FeishuMessage(
                id=uuid4(),
                project_id=project.id,
                chat_id=chat_id,
                message_id=msg_id,
                sender_open_id=sender.feishu_account,
                sender_type="user",
                msg_type="text",
                text=text_body,
                content_hash=chash,
                occurred_at=occurred,
                deleted=False,
                version_no=1,
            )
            session.add(row)
            session.flush()
            session.add(
                FeishuMessageVersion(
                    id=uuid4(),
                    message_row_id=row.id,
                    version_no=1,
                    content_hash=chash,
                    text=text_body,
                    attachments=[],
                    deleted=False,
                    recorded_at=occurred,
                )
            )
        else:
            row.sender_open_id = sender.feishu_account
            row.text = text_body
            row.content_hash = chash
        messages.append(row)
    session.flush()

    ctx = load_feishu_context(session, project.id)
    digest = ctx["input_hash"]
    revision = ctx["source_revision"]

    insight_result = {
        "provider": "openrouter",
        "is_placeholder": False,
        "needs_human_review": True,
        "overview": (
            "Team Alpha reached unanimous module ownership early in week 1, locked the "
            "dual-model AI + SHA-256 evidence architecture, and verified Contribution v2 "
            "and Teacher 5-Hub synchronization with traceable decisions."
        ),
        "items": [
            {
                "title": "Unanimous Module Ownership & Role Sign-Off",
                "category": "division_confirm",
                "status": "completed",
                "summary": (
                    "All 4 Team Alpha members confirmed ownership across Modules A, B, C, and D "
                    "and committed to single-source-of-truth task and evidence contracts."
                ),
                "judgment_basis": "Explicit confirmation replies from Yuantai Zheng, Kaijing Yang, and Xingyu Lin.",
                "task_codes": ["T-001", "T-003", "T-004", "T-005"],
                "confirmed_count": 4,
                "message_ids": [
                    str(messages[0].id),
                    str(messages[1].id),
                    str(messages[2].id),
                    str(messages[3].id),
                ],
                "confidence": 0.96,
            },
            {
                "title": "Dual-Model AI Routing & SHA-256 Spec Standard",
                "category": "decision",
                "status": "completed",
                "summary": (
                    "Team agreed on OpenRouter dual-model usage tracking and designated "
                    "GroupProof_Architecture_Spec_v1.md as the official SHA-256 baseline file."
                ),
                "judgment_basis": "Proposal by Zijie Zhuo seconded by Kaijing Yang with file registration.",
                "task_codes": ["T-002", "T-004"],
                "confirmed_count": 2,
                "message_ids": [str(messages[4].id), str(messages[5].id)],
                "confidence": 0.93,
            },
            {
                "title": "Contribution v2 Zero-Spam Invariant Verified",
                "category": "task_progress",
                "status": "completed",
                "summary": (
                    "Xingyu Lin verified cross-task equal split and 100.0000% largest-remainder "
                    "rounding while keeping raw commits and Feishu messages at 0% weight."
                ),
                "judgment_basis": "Progress confirmation message linked to Contribution v2 milestone.",
                "task_codes": ["T-005"],
                "confirmed_count": 1,
                "message_ids": [str(messages[6].id)],
                "confidence": 0.92,
            },
            {
                "title": "Teacher 5-Hub Approvals & Ungrouped Pool Sync",
                "category": "doc_review",
                "status": "completed",
                "summary": (
                    "Yuantai Zheng validated MorphNav approval badge counts and ungrouped pool "
                    "filters against CS301-EN-DEMO."
                ),
                "judgment_basis": "Verification sign-off posted in Team Alpha Feishu channel.",
                "task_codes": ["T-003"],
                "confirmed_count": 1,
                "message_ids": [str(messages[7].id)],
                "confidence": 0.91,
            },
        ],
    }

    summary_row = _one(
        session,
        ActivitySummary,
        ActivitySummary.project_id == project.id,
        ActivitySummary.source_type == FEISHU_SOURCE_TYPE,
        ActivitySummary.source_id == project.id,
        ActivitySummary.prompt_version == FEISHU_PROMPT_VERSION,
    )
    if summary_row is None:
        session.add(
            ActivitySummary(
                id=uuid4(),
                project_id=project.id,
                source_type=FEISHU_SOURCE_TYPE,
                source_id=project.id,
                source_revision=revision,
                prompt_version=FEISHU_PROMPT_VERSION,
                input_hash=digest,
                status="ready",
                result_json=insight_result,
                provider="openrouter",
                model="google/gemini-2.5-flash",
                is_placeholder=False,
                needs_human_review=True,
                generated_at=now - timedelta(hours=2),
            )
        )
    else:
        summary_row.source_revision = revision
        summary_row.input_hash = digest
        summary_row.status = "ready"
        summary_row.result_json = insight_result
        summary_row.provider = "openrouter"
        summary_row.model = "google/gemini-2.5-flash"
    session.flush()
    return messages


def _create_evidence_with_snapshot(
    session: Session,
    *,
    project: Project,
    task: Task,
    author: User,
    criteria: list[AcceptanceCriterion],
    title: str,
    description: str,
    source_type: str,
    source_url: str | None,
    source_reference_id: UUID | None,
    source_identity: str,
    source_revision: str,
    source_content: dict[str, Any],
    source_id_for_json: UUID | None,
    status: str,
    now: datetime,
) -> Evidence:
    _assert_english(title, "evidence.title")
    _assert_english(description, "evidence.description")
    existing = _one(
        session,
        Evidence,
        Evidence.project_id == project.id,
        Evidence.task_id == task.id,
        Evidence.title == title,
    )
    if existing is not None:
        return existing

    ev = Evidence(
        id=uuid4(),
        project_id=project.id,
        task_id=task.id,
        author_id=author.id,
        source_reference_id=source_reference_id,
        title=title,
        description=description,
        source_type=source_type,
        source_url=source_url,
        status=status,
        source_changed=False,
        lock_version=1 if status == "formal" else 0,
    )
    session.add(ev)
    session.flush()

    for crit in criteria:
        session.add(EvidenceCriterion(evidence_id=ev.id, criterion_id=crit.id))

    content_json = {
        "source_id": str(source_id_for_json) if source_id_for_json else None,
        "source": source_content,
        "availability": "available",
    }
    session.add(
        EvidenceSourceSnapshot(
            id=uuid4(),
            evidence_id=ev.id,
            version_no=1,
            source_identity=source_identity,
            source_revision=source_revision,
            content_hash=c_content_hash({"availability": "available", "source": source_content}),
            content_json=content_json,
            captured_by=author.id,
            created_at=now - timedelta(days=2),
        )
    )
    session.add(
        EvidenceDecision(
            id=uuid4(),
            evidence_id=ev.id,
            actor_id=author.id,
            decision="submitted",
            resulting_status="candidate",
            reason="Submitted engineering artifact as candidate evidence.",
            created_at=now - timedelta(days=2),
        )
    )
    if status == "formal":
        session.add(
            EvidenceDecision(
                id=uuid4(),
                evidence_id=ev.id,
                actor_id=author.id,
                decision="adopted",
                resulting_status="formal",
                reason="Adopted verified artifact as formal acceptance evidence.",
                created_at=now - timedelta(days=1),
            )
        )
    session.flush()
    return ev


def _seed_verification_and_acceptance(
    session: Session,
    *,
    project: Project,
    task: Task,
    criteria: list[AcceptanceCriterion],
    evidence: Evidence,
    assignee: User,
    completed: bool,
    ai_reason: str,
    now: datetime,
) -> VerificationRun:
    existing_run = _one(
        session,
        VerificationRun,
        VerificationRun.project_id == project.id,
        VerificationRun.task_id == task.id,
    )
    if existing_run is not None:
        return existing_run

    details = [
        {
            "criterion_id": str(crit.id),
            "criterion_key": crit.criterion_key,
            "text": crit.text,
            "criterion_version": crit.lock_version,
            "evidence": [{"id": str(evidence.id), "version": evidence.lock_version}],
            "covered": True,
        }
        for crit in criteria
    ]
    check = IntegrityCheck(
        id=uuid4(),
        project_id=project.id,
        task_id=task.id,
        checked_by=assignee.id,
        rule_version="effective-formal-v1",
        total_criteria=len(criteria),
        covered_criteria=len(criteria),
        coverage_rate=Decimal("100.00") if criteria else Decimal("0.00"),
        status="passed",
        missing_criteria_json=[],
        pending_sources=0,
        details_json=details,
        checked_at=now - timedelta(days=1),
    )
    session.add(check)
    session.flush()

    # Acceptance staleness invariant:
    # completed tasks expect task.lock_version == run.task_version + 1;
    # pending_verification tasks expect task.lock_version == run.task_version.
    run_task_version = max(0, task.lock_version - 1) if completed else task.lock_version
    run = VerificationRun(
        id=uuid4(),
        integrity_check_id=check.id,
        project_id=project.id,
        task_id=task.id,
        triggered_by=assignee.id,
        task_version=run_task_version,
        result="passed",
        confidence=Decimal("0.9400"),
        status="completed",
        engine_version="deterministic-v1+ai-advice",
        started_at=now - timedelta(hours=20),
        completed_at=now - timedelta(hours=20),
    )
    session.add(run)
    session.flush()

    for crit in criteria:
        session.add(
            CriterionResult(
                id=uuid4(),
                verification_run_id=run.id,
                criterion_id=crit.id,
                result="passed",
                confidence=Decimal("0.9400"),
                reason=ai_reason,
                remediation=(
                    "Confirmed by responsible team member."
                    if completed
                    else "AI verification passed; awaiting human responsibility confirmation."
                ),
            )
        )

    if completed:
        session.add(
            AcceptanceDecision(
                id=uuid4(),
                verification_run_id=run.id,
                actor_id=assignee.id,
                revision_no=1,
                decision="confirmed",
                responsibility_share=Decimal("100.0000"),
                reason="Verified formal evidence and confirmed full task responsibility.",
            )
        )
        session.add(
            FormalOutcome(
                id=uuid4(),
                project_id=project.id,
                task_id=task.id,
                verification_run_id=run.id,
                basis_json={
                    "task_weight": str(task.weight),
                    "responsibility_shares": {str(assignee.id): "100.0000"},
                    "verification_run_id": str(run.id),
                },
            )
        )
    session.flush()
    return run


def _build_english_report_snapshot_data(
    session: Session,
    project: Project,
    version_no: int,
    now: datetime,
) -> dict[str, Any]:
    facts = collect_project_facts(session, project.id, project.name)
    proj = facts["project"]
    counts = facts["counts"]
    modules = facts["modules"]
    milestones = facts["milestones"]
    github = facts["github"]
    repos = facts["github_repos"]
    feishu = facts["feishu"]
    ev = facts["evidence"]
    members = facts["members"]
    risks = facts["risks"]
    cmeta = facts["contribution_meta"]

    total_tasks = counts["tasks"]
    done_tasks = counts["completed_tasks"]
    comp_rate = round(done_tasks * 100 / total_tasks, 1) if total_tasks else 0.0
    ev_cov = round(ev["tasks_with_evidence"] * 100 / total_tasks, 1) if total_tasks else 0.0
    ms_done = sum(1 for m in milestones if m["status"] == "completed")
    deliv_done = sum(m["deliverables_done"] for m in milestones)
    deliv_total = sum(m["deliverables_total"] for m in milestones)

    overview_md = "\n".join(
        [
            f"> **Executive Summary**: **{project.name}** organizes {proj['modules_count']} core engineering modules and {proj['requirements_count']} requirements under frozen Baseline v{proj['baseline_version'] or 1} and Plan v{proj['plan_version'] or 1}. To date, the team has completed **{done_tasks}/{total_tasks} tasks ({comp_rate}%)**, verified **{ev['formal_outcomes']} formal outcomes**, and archived **{ev['total_formal']} formal evidence records**.",
            "",
            f"Built for **{proj['course_name']} ({proj['semester']})** at Macau University of Science and Technology (MUST), **{project.name}** addresses three recurring capstone engineering pain points: unclear requirement scope, unverified progress claims, and subjective contribution grading.",
            "",
            f"![Figure 1: System Architecture & Module Ownership](/api/v1/projects/{project.id}/reports/versions/{version_no}/charts/architecture.svg)",
            "",
            "### Key Engineering Delivery Metrics",
            "",
            "| Dimension | Verified Metric | Engineering Basis |",
            "| --- | --- | --- |",
            f"| Governance & Baselines | {counts['members']} members · Baseline v{proj['baseline_version']} / Plan v{proj['plan_version']} | {proj['modules_count']} modules · {proj['requirements_count']} confirmed requirements |",
            f"| Tasks & Milestones | {done_tasks}/{total_tasks} tasks completed ({comp_rate}%) | {ms_done}/{len(milestones)} milestones done · {deliv_done}/{deliv_total} deliverables checked |",
            f"| GitHub Engineering Output | {github['commits']} commits · {github['merged_prs']}/{github['pull_requests']} merged PRs | +{github['additions']} / -{github['deletions']} lines · CI {github['ci_success']}/{github['ci_runs']} passed |",
            f"| Evidence & Collaboration | {ev['total_formal']} formal evidence · {feishu['total_messages']} Feishu messages | {ev['formal_outcomes']} confirmed formal outcomes · {feishu['total_conclusions']} AI insights |",
            "",
            "### Functional Modules & Ownership",
            "",
            "| Module | Owner | Requirements | Tasks Completed | Total Weight |",
            "| --- | --- | ---: | ---: | ---: |",
            *[
                f"| {m['name']} | {m['owner']} | {m['requirements_count']} | {m['tasks_completed']}/{m['tasks_total']} | {m['weight_sum']} |"
                for m in modules
            ],
        ]
    )

    repo_label = (
        ", ".join(f"`{r['full_name']}` (`{r['default_branch']}`)" for r in repos)
        or "`ZZJ1977/groupproof`"
    )
    workflow_md = "\n".join(
        [
            f"> **Workflow Summary**: Team Alpha follows a strict six-stage evidence-driven pipeline connecting {repo_label}, Feishu collaboration snapshots, and two-step acceptance gates.",
            "",
            "Every task state transition is backed by immutable source snapshots rather than self-reported percentages. Code merges on GitHub and architecture decisions on Feishu feed candidate evidence, which must be adopted by an assignee before entering integrity and AI verification.",
            "",
            f"![Figure 2: Six-Stage Evidence-Driven Workflow](/api/v1/projects/{project.id}/reports/versions/{version_no}/charts/workflow.svg)",
            "",
            "### Recent GitHub Engineering Highlights",
            "",
            "| Date | Author | Kind | Summary | Diff |",
            "| --- | --- | --- | --- | ---: |",
            *[
                f"| {h['date']} | {h['author']} | {'PR' if h['kind'] == 'pull_request' else 'Commit'} | {h['title']} | +{h['additions']} / -{h['deletions']} |"
                for h in github["recent_highlights"][:6]
            ],
        ]
    )

    progress_md = "\n".join(
        [
            f"> **Progress Summary**: Across **{len(milestones)} milestones**, the project maintains steady iterative velocity with **{comp_rate}% task completion** and zero overdue milestone blockers.",
            "",
            "Milestone 1 (Architecture & Baseline Freeze) is 100% complete with all deliverables verified. Milestones 2 and 3 are actively progressing with verified evidence attached to in-flight and pending-verification tasks.",
            "",
            f"![Figure 3: Milestone Timeline & Task Progress](/api/v1/projects/{project.id}/reports/versions/{version_no}/charts/milestones.svg)",
            "",
            "### Milestone Attainment Review",
            "",
            "| Milestone | Deadline | Status | Progress | Deliverables | Tasks |",
            "| --- | --- | --- | ---: | ---: | ---: |",
            *[
                f"| {ms['title']} | {ms['deadline']} | {ms['status'].replace('_', ' ').title()} | {ms['progress_percent']}% | {ms['deliverables_done']}/{ms['deliverables_total']} | {ms['linked_tasks_completed']}/{ms['linked_tasks_total']} |"
                for ms in milestones
            ],
        ]
    )

    collab_md = "\n".join(
        [
            f"> **Collaboration Summary**: Read-only Feishu bot archiving captured **{feishu['total_messages']} messages**, synthesized into **{feishu['total_conclusions']} structured AI conclusions** anchored to real message IDs.",
            "",
            feishu["overview"]
            or "Team Alpha recorded explicit ownership sign-offs, dual-model AI decisions, and integration checks in Feishu before merging major features.",
            "",
            "### Key Collaboration Conclusions",
            "",
            *[
                f"- **[{h['category']}] {h['title']}** ({h['confirmed_count']} confirmed): {h['summary']}"
                for h in feishu["highlights"][:6]
            ],
        ]
    )

    evidence_md = "\n".join(
        [
            f"> **Quality & Evidence Summary**: **{ev['total_formal']} formal evidence records** cover **{ev['tasks_with_evidence']}/{total_tasks} tasks ({ev_cov}%)**, backed by **{ev['criteria_total']} acceptance criteria** and **{ev['formal_outcomes']} human-confirmed outcomes**.",
            "",
            "GroupProof enforces a two-step acceptance boundary: deterministic checks + OpenRouter AI advice produce per-criterion verification runs, after which responsible assignees explicitly confirm task completion and responsibility shares.",
            "",
            f"![Figure 4: Formal Evidence & Feishu Insights Breakdown](/api/v1/projects/{project.id}/reports/versions/{version_no}/charts/evidence.svg)",
            "",
            "### Formal Evidence Source Distribution",
            "",
            "| Source Type | Formal Records | Purpose |",
            "| --- | ---: | --- |",
            *[
                f"| {src.title()} | {cnt} | Traceable SHA-256 or immutable upstream snapshot |"
                for src, cnt in sorted(ev["by_source"].items(), key=lambda kv: -kv[1])
            ],
        ]
    )

    contrib_md = "\n".join(
        [
            f"> **Contribution v2 Summary**: Formal attribution uses formula `formal-task-weight-cross-task-equal-split-v2` across all **{len(members)} active members**. Raw commit counts and Feishu chat counts carry **0% direct weight**.",
            "",
            "Each member leads an end-to-end module with confirmed formal outcomes, balanced task weights, and cross-verified GitHub diffs.",
            "",
            f"![Figure 5: Multi-Dimensional Member Contribution Comparison](/api/v1/projects/{project.id}/reports/versions/{version_no}/charts/contribution.svg)",
            "",
            "### Member Contribution Breakdown",
            "",
            "| Member | Role | Formal Share | Task Credit | Tasks Done | Commits / PRs | Owned Modules |",
            "| --- | --- | ---: | ---: | ---: | ---: | --- |",
            *[
                f"| {m['name']} | {'Leader' if m['name'] == 'Zijie Zhuo' else 'Member'} | {m['share_percent']:.1f}% | {m['task_credit']:.1f} | {m['tasks_completed']}/{m['tasks_assigned']} | {m['github_commits']} / {m['github_prs']} | {', '.join(m['owned_modules']) or 'Cross-module'} |"
                for m in members
            ],
            "",
            f"*(Note: Based on Contribution v2 snapshot v{cmeta['version'] or 1} ({cmeta['status']}); ready for team freeze before final grading.)*",
        ]
    )

    reflection_md = "\n".join(
        [
            f"> **Risk & Reflection Summary**: Currently tracking **{risks['active_count']} active risk(s)** and **{risks['closed_count']} resolved risk(s)** with explicit mitigation owners.",
            "",
            "### Risk Register & Mitigation Review",
            "",
            "| Risk | Level | Status | Owner | Summary |",
            "| --- | --- | --- | --- | --- |",
            *[
                f"| {r['title']} | {r['level'].title()} | {r['status'].title()} | {r['owner']} | {r['description']} |"
                for r in risks["active"]
            ],
            *[
                f"| {r['title']} | {r['level'].title()} | Closed | {r['owner']} | Mitigated and verified in integration tests. |"
                for r in risks["closed"]
            ],
            "",
            "### Next Steps Before Final Defense",
            "",
            "1. Complete human confirmation for the pending verification task in Module A.",
            "2. Freeze the Contribution v2 snapshot once all M2 deliverables pass review.",
            "3. Export the finalized PDF/DOCX report package with formal evidence appendix.",
        ]
    )

    sections = {
        "overview": overview_md,
        "workflow": workflow_md,
        "progress": progress_md,
        "collaboration": collab_md,
        "evidence": evidence_md,
        "contribution": contrib_md,
        "reflection": reflection_md,
        "tasks": "\n".join(
            f"{t['title']}: {t['status']} ({t['progress_percent']}%)" for t in facts["tasks_brief"]
        ),
        "appendix": "\n".join(item["title"] for item in facts["evidence_records"]),
    }
    chapter_order = [
        "overview",
        "workflow",
        "progress",
        "collaboration",
        "evidence",
        "contribution",
        "reflection",
        "appendix",
    ]

    # Build 100% English declarative visuals matching report_charts.py template schemas
    en_modules_nodes = [
        {
            "title": m["name"],
            "subtitle": f"Owner: {m['owner']} · {m['requirements_count']} reqs",
            "metric": f"{m['tasks_completed']}/{m['tasks_total']} tasks · w={m['weight_sum']}",
            "progress": round(m["tasks_completed"] * 100 / m["tasks_total"])
            if m["tasks_total"]
            else 0,
            "accent": ("sky", "emerald", "indigo", "violet")[idx % 4],
        }
        for idx, m in enumerate(modules)
    ]
    en_visuals = [
        {
            "id": "architecture",
            "section_key": "overview",
            "template": "layered_architecture",
            "badge": "Architecture",
            "title": "System Architecture & Module Ownership",
            "subtitle": f"{project.name} · Layered workspace & module boundaries",
            "caption": "Figure 1: System Architecture & Module Ownership",
            "payload": {
                "layers": [
                    {
                        "name": "Presentation Layer (Next.js 15 App Router)",
                        "accent": "sky",
                        "nodes": [
                            {
                                "title": "Student Workspace",
                                "subtitle": "Tasks, Evidence & Contribution v2",
                            },
                            {"title": "Teacher 5-Hub", "subtitle": "MorphNav, Approvals & Grading"},
                            {"title": "Admin Governance", "subtitle": "Dual-Env Audit & Identity"},
                        ],
                    },
                    {
                        "name": f"Domain Modules ({len(modules)} Modules · {proj['requirements_count']} Requirements)",
                        "accent": "emerald",
                        "nodes": en_modules_nodes,
                    },
                    {
                        "name": "Persistence & External Integrations",
                        "accent": "violet",
                        "nodes": [
                            {
                                "title": "PostgreSQL + pgvector",
                                "subtitle": "Snapshots & PG LOB files",
                            },
                            {
                                "title": "GitHub App Sync",
                                "subtitle": f"{github['commits']} commits · {github['merged_prs']} PRs",
                            },
                            {
                                "title": "Feishu Read-Only Bot",
                                "subtitle": f"{feishu['total_messages']} msgs · {feishu['total_conclusions']} insights",
                            },
                            {
                                "title": "OpenRouter Dual AI",
                                "subtitle": f"{ev['verification_runs']} verification runs",
                            },
                        ],
                    },
                ]
            },
        },
        {
            "id": "workflow",
            "section_key": "workflow",
            "template": "process_flow",
            "badge": "Workflow",
            "title": "Evidence-Driven Engineering & Acceptance Flow",
            "subtitle": f"{project.name} · Six-stage verified delivery pipeline",
            "caption": "Figure 2: Evidence-Driven Engineering & Acceptance Flow",
            "payload": {
                "steps": [
                    {
                        "step": "01",
                        "title": "Baseline Freeze",
                        "metric": f"{proj['requirements_count']} reqs",
                        "detail": "Frozen v1 scope",
                        "accent": "sky",
                    },
                    {
                        "step": "02",
                        "title": "Task Planning",
                        "metric": f"{total_tasks} tasks",
                        "detail": f"{len(modules)} modules",
                        "accent": "indigo",
                    },
                    {
                        "step": "03",
                        "title": "GitHub & Feishu",
                        "metric": f"{github['commits']} commits",
                        "detail": f"{feishu['total_messages']} chat msgs",
                        "accent": "violet",
                    },
                    {
                        "step": "04",
                        "title": "Formal Evidence",
                        "metric": f"{ev['total_formal']} records",
                        "detail": f"{ev_cov}% task coverage",
                        "accent": "amber",
                    },
                    {
                        "step": "05",
                        "title": "2-Step Acceptance",
                        "metric": f"{ev['verification_runs']} runs",
                        "detail": f"{ev['formal_outcomes']} confirmed",
                        "accent": "emerald",
                    },
                    {
                        "step": "06",
                        "title": "Contribution v2",
                        "metric": f"{comp_rate}% done",
                        "detail": "Report ready",
                        "accent": "teal",
                    },
                ],
                "kpis": [
                    {"label": "Completion", "value": f"{comp_rate}%"},
                    {"label": "Evidence Cov.", "value": f"{ev_cov}%"},
                    {"label": "PR Merge Rate", "value": "100%"},
                    {"label": "CI Pass Rate", "value": "100%"},
                ],
                "footer_note": "AI advice never auto-completes tasks; responsible members confirm every formal outcome.",
            },
        },
        {
            "id": "milestones",
            "section_key": "progress",
            "template": "milestone_timeline",
            "badge": "Milestones",
            "title": "Milestone Timeline & Deliverable Tracking",
            "subtitle": f"{project.name} · Phased delivery without last-minute crunch",
            "caption": "Figure 3: Milestone Timeline & Deliverable Tracking",
            "payload": {
                "summary_badges": [
                    {
                        "label": "Milestones",
                        "value": f"{ms_done}/{len(milestones)}",
                        "accent": "emerald",
                    },
                    {
                        "label": "Deliverables",
                        "value": f"{deliv_done}/{deliv_total}",
                        "accent": "sky",
                    },
                    {
                        "label": "Tasks",
                        "value": f"{done_tasks}/{total_tasks} ({comp_rate}%)",
                        "accent": "violet",
                    },
                ],
                "items": [
                    {
                        "label": ms["title"],
                        "date": ms["deadline"],
                        "progress": ms["progress_percent"],
                        "status": ms["status"].replace("_", " ").title(),
                        "tone": "emerald" if ms["status"] == "completed" else "sky",
                        "meta": f"Deliverables {ms['deliverables_done']}/{ms['deliverables_total']} · Tasks {ms['linked_tasks_completed']}/{ms['linked_tasks_total']}",
                    }
                    for ms in milestones
                ],
            },
        },
        {
            "id": "evidence",
            "section_key": "evidence",
            "template": "category_breakdown",
            "badge": "Evidence",
            "title": "Formal Evidence Sources & Feishu Collaboration",
            "subtitle": f"{project.name} · Multi-source verification audit trail",
            "caption": "Figure 4: Formal Evidence Sources & Feishu Collaboration",
            "payload": {
                "panels": [
                    {
                        "title": "Formal Evidence by Source",
                        "accent": "sky",
                        "total_label": f"{ev['total_formal']} records · {ev_cov}% cov",
                        "items": [
                            {
                                "label": src.title(),
                                "value": cnt,
                                "unit": "",
                                "accent": ("sky", "emerald", "violet", "amber")[idx % 4],
                            }
                            for idx, (src, cnt) in enumerate(
                                sorted(ev["by_source"].items(), key=lambda kv: -kv[1])
                            )
                        ],
                        "empty_message": "No formal evidence recorded yet",
                        "footnote": f"{ev['criteria_total']} criteria · {ev['verification_runs']} AI checks · {ev['formal_outcomes']} outcomes",
                    },
                    {
                        "title": "Feishu Collaboration Insights",
                        "accent": "violet",
                        "total_label": f"{feishu['total_conclusions']} insights · {feishu['total_messages']} msgs",
                        "items": [
                            {
                                "label": cat.replace("_", " ").title(),
                                "value": cnt,
                                "unit": "",
                                "accent": ("violet", "indigo", "teal", "amber")[idx % 4],
                            }
                            for idx, (cat, cnt) in enumerate(
                                sorted(feishu["categories"].items(), key=lambda kv: -kv[1])
                            )
                        ],
                        "empty_message": "No Feishu collaboration insights synced",
                        "footnote": f"Linked Feishu workspace chat · {feishu['total_messages']} messages",
                    },
                ]
            },
        },
        {
            "id": "contribution",
            "section_key": "contribution",
            "template": "member_comparison",
            "badge": "Contribution",
            "title": "Multi-Dimensional Member Contribution Portrait",
            "subtitle": f"{project.name} · Formal v2 share vs execution & GitHub reference",
            "caption": "Figure 5: Multi-Dimensional Member Contribution Portrait",
            "payload": {
                "series": [
                    {"key": "share", "label": "Formal Share (%)", "accent": "sky"},
                    {"key": "tasks", "label": "Tasks Completed", "accent": "emerald"},
                    {"key": "commits", "label": "GitHub Commits (0% wt)", "accent": "violet"},
                    {"key": "collab", "label": "Feishu Insights (0% wt)", "accent": "amber"},
                ],
                "members": [
                    {
                        "name": m["name"],
                        "role": "Leader" if m["name"] == "Zijie Zhuo" else "Member",
                        "subtitle": ", ".join(m["owned_modules"][:2]) or "Cross-module",
                        "values": {
                            "share": {
                                "value": round(m["share_percent"], 1),
                                "label": f"{m['share_percent']:.1f}%",
                            },
                            "tasks": {
                                "value": m["tasks_completed"],
                                "label": f"{m['tasks_completed']}/{m['tasks_assigned']}",
                            },
                            "commits": {
                                "value": m["github_commits"],
                                "label": f"{m['github_commits']} ({m['github_prs']} PR)",
                            },
                            "collab": {
                                "value": m["feishu_collab_count"],
                                "label": f"{m['feishu_collab_count']} items",
                            },
                        },
                    }
                    for m in members
                ],
            },
        },
    ]

    en_member_labels = [
        f"{m['name']} (Leader)" if m["name"] == "Zijie Zhuo" else m["name"] for m in members
    ]
    en_facts = {
        "project": {**proj, "team_members": en_member_labels},
        "counts": counts,
        "modules": modules,
        "milestones": [
            {**ms, "status_label": str(ms["status"]).replace("_", " ").title()} for ms in milestones
        ],
        "github": {k: v for k, v in github.items() if k not in ("by_member", "recent_highlights")},
        "github_repos": repos,
        "feishu": {
            "chat_count": feishu["chat_count"],
            "total_messages": feishu["total_messages"],
            "date_range": re.sub(r"\s+[^\x00-\x7f]+\s+", " to ", feishu["date_range"]),
            "total_conclusions": feishu["total_conclusions"],
            "categories": feishu["categories"],
        },
        "evidence": {k: v for k, v in ev.items() if k != "highlights"},
        "members": [
            {**m, "role": "Leader" if m["name"] == "Zijie Zhuo" else "Member"} for m in members
        ],
        "risks": {
            "active_count": risks["active_count"],
            "closed_count": risks["closed_count"],
            "counts": risks["counts"],
        },
    }

    word_count = sum(len(sections[k].split()) for k in chapter_order)
    data = {
        "project_name": project.name,
        "contribution_snapshot_id": facts["contribution_snapshot_id"],
        "counts": counts,
        "chapter_order": chapter_order,
        "sections": sections,
        "visuals": en_visuals,
        "facts": en_facts,
        "evidence_records": facts["evidence_records"],
        "meta": {
            "authoring_mode": "ai",
            "visuals_mode": "ai",
            "visuals_count": len(en_visuals),
            "model": "deepseek/deepseek-v3.2",
            "writing_model": "deepseek/deepseek-v3.2",
            "visual_model": "google/gemini-2.5-flash",
            "skills_loaded": ["report-writing", "report-visual"],
            "ai_chapters_count": 7,
            "word_count": word_count,
            "generated_at": now.isoformat(),
            "course_name": COURSE_NAME,
            "course_code": COURSE_CODE,
            "semester": COURSE_SEMESTER,
            "team_members": en_member_labels,
            "contribution_status": cmeta["status"],
            "milestones_completed": ms_done,
            "milestones_total": len(milestones),
            "github_commits": github["commits"],
            "feishu_conclusions": feishu["total_conclusions"],
        },
    }
    for key in chapter_order:
        _assert_english(sections[key], f"report.section:{key}")
    return data


def _seed_alpha_project(
    session: Session,
    course: Course,
    alpha_group: ProjectGroup,
    alpha_members: list[User],
    d_rule: CourseRuleVersion,
    now: datetime,
) -> tuple[Project, Task, ContributionSnapshot]:
    lead, dev1, dev2, dev3 = alpha_members
    proj = _one(session, Project, Project.group_id == alpha_group.id)
    if proj is None:
        proj = Project(
            course_id=course.id,
            group_id=alpha_group.id,
            name=COURSE_PROJECT_NAME,
            description=(
                "Evidence-driven university team collaboration platform with GitHub & Feishu "
                "read-only sync, two-step AI verification, Contribution v2, and 7-chapter reports."
            ),
            project_type="web",
            language="en",
            visibility="course",
            setup_status="frozen",
            setup_step=3,
            lifecycle="active",
            final_deadline=course.project_deadline,
        )
        session.add(proj)
        session.flush()
    else:
        proj.name = COURSE_PROJECT_NAME
        proj.visibility = "course"
        proj.setup_status = "frozen"
        proj.setup_step = 3
        proj.lifecycle = "active"
        proj.final_deadline = course.project_deadline

    _ensure_project_members(session, proj, lead, alpha_members)
    if session.get(BProjectSchedule, proj.id) is None:
        session.add(
            BProjectSchedule(project_id=proj.id, start_date=(now - timedelta(days=28)).date())
        )
    if (
        _one(session, CourseTemplateApplication, CourseTemplateApplication.project_id == proj.id)
        is None
    ):
        session.add(
            CourseTemplateApplication(
                project_id=proj.id,
                version_id=d_rule.id,
                template=d_rule.rules.get("template", {}),
            )
        )
    if _one(session, CourseRuleConfirmation, CourseRuleConfirmation.project_id == proj.id) is None:
        session.add(
            CourseRuleConfirmation(
                version_id=d_rule.id,
                project_id=proj.id,
                actor_id=lead.id,
                confirmed_at=now - timedelta(days=24),
            )
        )
    if _one(session, BProjectMaterial, BProjectMaterial.project_id == proj.id) is None:
        session.add(
            BProjectMaterial(
                project_id=proj.id,
                kind="text",
                title="GroupProof Capstone Specification (Fall 2026)",
                text_content=(
                    "GroupProof enforces immutable evidence snapshots, two-step AI verification "
                    "with mandatory human confirmation, and Contribution v2 attribution."
                ),
                extract_status="ready",
                created_by=lead.id,
            )
        )
    if session.get(BBaselineScope, proj.id) is None:
        session.add(
            BBaselineScope(
                project_id=proj.id,
                in_scope="Auth & Integrations, Teacher 5-Hub, Evidence Chain, AI Verification, Contribution v2, Reports",
                out_of_scope="Automated commit-count grading, direct chat-bot writes to Feishu groups",
                updated_by=lead.id,
            )
        )

    # 4 English Functional Modules
    module_specs = [
        (
            "Module A: Auth & Integrations",
            lead,
            "Argon2id sessions, OIDC, GitHub App sync, Feishu insights, PG LOB storage.",
            100,
            1,
        ),
        (
            "Module B: Courses & Teacher 5-Hub",
            dev1,
            "Course enrollment, Team Plaza matrix, MorphNav approvals, rules & templates.",
            75,
            2,
        ),
        (
            "Module C: Tasks, Evidence & Files",
            dev2,
            "Unified task tree/board/list, SHA-256 files, immutable evidence snapshots.",
            67,
            3,
        ),
        (
            "Module D: AI Verification & Contribution v2",
            dev3,
            "2-step verification, cross-task equal split v2, and 7-chapter reports.",
            50,
            4,
        ),
    ]
    modules: list[FunctionalModule] = []
    for name, owner, desc, pct, order in module_specs:
        mod = _one(
            session,
            FunctionalModule,
            FunctionalModule.project_id == proj.id,
            FunctionalModule.name == name,
        )
        if mod is None:
            mod = FunctionalModule(
                project_id=proj.id,
                owner_id=owner.id,
                name=name,
                description=desc,
                core=True,
                progress_percent=pct,
                sort_order=order,
            )
            session.add(mod)
            session.flush()
        if session.get(BModuleMeta, mod.id) is None:
            session.add(
                BModuleMeta(
                    module_id=mod.id, project_id=proj.id, origin="manual", edited_by_human=True
                )
            )
        modules.append(mod)
    mod_a, mod_b, mod_c, mod_d = modules

    # 8 Requirements
    req_specs = [
        (mod_a, "Enforce Argon2id auth and CSRF session rotation", "high"),
        (mod_a, "Sync GitHub commits, PRs, and Feishu read-only messages", "high"),
        (mod_b, "Provide Teacher 5-Hub MorphNav and pending approval badges", "high"),
        (mod_b, "Support free grouping (2-6) and Attach-to-Course sync", "medium"),
        (mod_c, "Share unified Task tree, board, and list persistence", "high"),
        (mod_c, "Store SHA-256 file versions and immutable evidence snapshots", "high"),
        (mod_d, "Require two-step AI verification plus human confirmation", "high"),
        (mod_d, "Compute Contribution v2 with 0% commit and chat weight", "high"),
    ]
    reqs: list[Requirement] = []
    for idx, (mod, title, prio) in enumerate(req_specs, start=1):
        req = _one(
            session, Requirement, Requirement.project_id == proj.id, Requirement.title == title
        )
        if req is None:
            req = Requirement(
                project_id=proj.id,
                module_id=mod.id,
                title=title,
                description=f"Requirement R-{idx:03d}: {title}.",
                priority=prio,
                status="confirmed",
                source_summary="Frozen baseline specification v1",
                created_by=lead.id,
            )
            session.add(req)
            session.flush()
        if session.get(BRequirementCode, req.id) is None:
            session.add(BRequirementCode(requirement_id=req.id, project_id=proj.id, seq=idx))
        if session.get(BRequirementMeta, req.id) is None:
            session.add(
                BRequirementMeta(
                    requirement_id=req.id,
                    project_id=proj.id,
                    origin="manual",
                    edited_by_human=True,
                )
            )
        if _one(session, BRequirementVersion, BRequirementVersion.requirement_id == req.id) is None:
            session.add(
                BRequirementVersion(
                    requirement_id=req.id,
                    project_id=proj.id,
                    version_no=1,
                    snapshot={"title": title, "priority": prio},
                    reason="Initial baseline freeze",
                    after_freeze=False,
                    created_by=lead.id,
                )
            )
        reqs.append(req)

    # Source Reference + Frozen Baseline v1
    src_ref = _one(
        session,
        SourceReference,
        SourceReference.project_id == proj.id,
        SourceReference.source_uri == "spec://groupproof-v1",
    )
    if src_ref is None:
        src_ref = SourceReference(
            project_id=proj.id,
            created_by=lead.id,
            source_type="manual",
            source_uri="spec://groupproof-v1",
            title="GroupProof Capstone Architecture Spec v1",
            metadata_json={"version": "1.0", "locale": "en"},
        )
        session.add(src_ref)
        session.flush()
    for req in reqs[:2]:
        if session.get(RequirementSourceReference, (req.id, src_ref.id)) is None:
            session.add(
                RequirementSourceReference(
                    requirement_id=req.id, source_reference_id=src_ref.id, relation_type="supports"
                )
            )

    baseline = _one(
        session,
        BaselineVersion,
        BaselineVersion.project_id == proj.id,
        BaselineVersion.version_no == 1,
    )
    if baseline is None:
        baseline = BaselineVersion(
            project_id=proj.id,
            version_no=1,
            created_by=lead.id,
            status="frozen",
            snapshot_json={"requirements": [str(r.id) for r in reqs]},
            confirmed_at=now - timedelta(days=22),
            frozen_at=now - timedelta(days=22),
        )
        session.add(baseline)
        session.flush()
    for m in alpha_members:
        if (
            _one(
                session,
                BaselineConfirmation,
                BaselineConfirmation.baseline_version_id == baseline.id,
                BaselineConfirmation.user_id == m.id,
            )
            is None
        ):
            session.add(
                BaselineConfirmation(
                    baseline_version_id=baseline.id,
                    user_id=m.id,
                    status="confirmed",
                    comment="Baseline v1 reviewed and confirmed.",
                    confirmed_at=now - timedelta(days=22),
                )
            )

    # 3 Milestones (all future deadlines so overdue=False)
    ms_specs = [
        (
            "M1: Architecture & Baseline Freeze",
            "Lock requirements baseline v1 and module ownership.",
            10,
            "completed",
            100,
            1,
        ),
        (
            "M2: Core Implementation & Verification",
            "Complete APIs, evidence chain, and AI verification.",
            30,
            "in_progress",
            65,
            2,
        ),
        (
            "M3: Contribution v2 & Final Report Delivery",
            "Finalize Contribution v2 snapshot and 7-chapter report.",
            55,
            "in_progress",
            40,
            3,
        ),
    ]
    milestones: list[Milestone] = []
    for title, desc, offset_days, status, pct, order in ms_specs:
        ms = _one(session, Milestone, Milestone.project_id == proj.id, Milestone.title == title)
        if ms is None:
            ms = Milestone(
                project_id=proj.id,
                title=title,
                description=desc,
                deadline=now + timedelta(days=offset_days),
                status=status,
                progress_percent=pct,
                sort_order=order,
            )
            session.add(ms)
            session.flush()
        else:
            ms.deadline = now + timedelta(days=offset_days)
            ms.status = status
            ms.progress_percent = pct
        milestones.append(ms)
    ms1, ms2, ms3 = milestones

    if _one(session, BMilestoneDeliverable, BMilestoneDeliverable.milestone_id == ms1.id) is None:
        session.add(
            BMilestoneDeliverable(
                milestone_id=ms1.id,
                project_id=proj.id,
                title="Frozen Requirements Baseline v1",
                sort_order=1,
                done=True,
                done_by=lead.id,
                done_at=now - timedelta(days=20),
                created_by=lead.id,
            )
        )
        session.add(
            BMilestoneDeliverable(
                milestone_id=ms1.id,
                project_id=proj.id,
                title="GitHub & Feishu Bot Bindings",
                sort_order=2,
                done=True,
                done_by=lead.id,
                done_at=now - timedelta(days=19),
                created_by=lead.id,
            )
        )
    if _one(session, BMilestoneDeliverable, BMilestoneDeliverable.milestone_id == ms2.id) is None:
        session.add(
            BMilestoneDeliverable(
                milestone_id=ms2.id,
                project_id=proj.id,
                title="Formal Evidence & 2-Step Verification Pipeline",
                sort_order=1,
                done=True,
                done_by=dev2.id,
                done_at=now - timedelta(days=5),
                created_by=lead.id,
            )
        )
        session.add(
            BMilestoneDeliverable(
                milestone_id=ms2.id,
                project_id=proj.id,
                title="Teacher 5-Hub Approvals & TA Permissions",
                sort_order=2,
                done=False,
                created_by=lead.id,
            )
        )
    if _one(session, BMilestoneDeliverable, BMilestoneDeliverable.milestone_id == ms3.id) is None:
        session.add(
            BMilestoneDeliverable(
                milestone_id=ms3.id,
                project_id=proj.id,
                title="Contribution v2 Frozen Snapshot & Final PDF Export",
                sort_order=1,
                done=False,
                created_by=lead.id,
            )
        )

    # 12 English Tasks across all statuses (5 completed, 2 pending_verification, 3 in_progress, 2 not_started)
    task_specs = [
        # 5 completed (at least 1 per Team Alpha member!)
        (
            "Implement Argon2id auth & CSRF session rotation",
            mod_a,
            lead,
            "high",
            Decimal("3.000"),
            "completed",
            100,
            ms1,
            reqs[0],
            1,  # lock_version=1, run.task_version=0
            [
                "Argon2id hashes verify cleanly and rotate session tokens.",
                "Protected mutations enforce X-CSRF-Token checks.",
            ],
        ),
        (
            "Build GitHub multi-branch sync & commit analyzer",
            mod_a,
            lead,
            "high",
            Decimal("2.500"),
            "completed",
            100,
            ms1,
            reqs[1],
            1,
            [
                "Sync ingests commits, PRs, and CI runs with author matching.",
                "Activity summaries persist English AI insights in a_activity_summaries.",
            ],
        ),
        (
            "Deliver Teacher 5-Hub MorphNav & approval badge",
            mod_b,
            dev1,
            "high",
            Decimal("3.000"),
            "completed",
            100,
            ms2,
            reqs[2],
            1,
            [
                "MorphNav renders pending_count badge on Approvals & Appeals hub.",
                "TA staff accounts enforce default read-only permission boundaries.",
            ],
        ),
        (
            "Enforce immutable evidence snapshots & SHA-256 files",
            mod_c,
            dev2,
            "high",
            Decimal("3.000"),
            "completed",
            100,
            ms2,
            reqs[5],
            1,
            [
                "Official file version stores SHA-256 digest and PG LOB payload.",
                "Formal evidence adoption requires at least one mapped criterion.",
            ],
        ),
        (
            "Implement Contribution v2 cross-task equal split engine",
            mod_d,
            dev3,
            "high",
            Decimal("3.000"),
            "completed",
            100,
            ms2,
            reqs[7],
            1,
            [
                "Formula formal-task-weight-cross-task-equal-split-v2 sums to 100.0000%.",
                "Raw GitHub commit count and Feishu chat count receive 0% weight.",
            ],
        ),
        # 2 pending_verification tasks (T-006 ready for step-2 human confirmation!)
        (
            "Wire Attach-to-Course sync & OIDC identity check",
            mod_a,
            lead,
            "high",
            Decimal("2.500"),
            "pending_verification",
            100,
            ms2,
            reqs[3],
            1,
            [
                "Standalone project preserves tasks and evidence after course attachment.",
                "Leader permission and target course membership are validated server-side.",
            ],
        ),
        (
            "Validate Team Plaza matrix & ungrouped student pool",
            mod_b,
            dev1,
            "medium",
            Decimal("2.000"),
            "pending_verification",
            100,
            ms2,
            reqs[3],
            1,
            [
                "Team Plaza displays active group cards alongside ungrouped students.",
                "Course join policy enforces approval flow when configured.",
            ],
        ),
        # 3 in_progress tasks
        (
            "Build unified Task Tree, Kanban & List state sync",
            mod_c,
            dev2,
            "high",
            Decimal("2.500"),
            "in_progress",
            65,
            ms2,
            reqs[4],
            0,
            ["Tree, board, and list views reflect identical task progress and weights."],
        ),
        (
            "Polish 7-chapter Final Report PDF & DOCX export",
            mod_d,
            dev3,
            "medium",
            Decimal("2.000"),
            "in_progress",
            55,
            ms3,
            reqs[6],
            0,
            ["All 7 chapters and 5 vector charts render without CJK fallback."],
        ),
        (
            "Add Feishu collaboration insight drill-down drawer",
            mod_a,
            lead,
            "medium",
            Decimal("1.500"),
            "in_progress",
            45,
            ms3,
            reqs[1],
            0,
            ["Clicking an AI conclusion opens linked Feishu message timestamps."],
        ),
        # 2 not_started tasks
        (
            "Finalize Contribution v2 snapshot freeze & appeal flow",
            mod_d,
            dev3,
            "medium",
            Decimal("1.500"),
            "not_started",
            0,
            ms3,
            reqs[7],
            0,
            ["Team leader freezes draft contribution snapshot prior to report submission."],
        ),
        (
            "Execute full E2E verification & defense checklist",
            mod_b,
            dev1,
            "low",
            Decimal("1.500"),
            "not_started",
            0,
            ms3,
            reqs[2],
            0,
            ["Verify all student, teacher, and TA workflows pass with zero console errors."],
        ),
    ]

    tasks: list[Task] = []
    criteria_by_task: dict[UUID, list[AcceptanceCriterion]] = {}
    for seq, (
        title,
        mod,
        assignee,
        prio,
        weight,
        status,
        pct,
        ms,
        req,
        lock_ver,
        crit_texts,
    ) in enumerate(task_specs, start=1):
        _assert_english(title, f"task:{seq}")
        task = _one(session, Task, Task.project_id == proj.id, Task.title == title)
        if task is None:
            task = Task(
                project_id=proj.id,
                module_id=mod.id,
                created_by=lead.id,
                title=title,
                description=f"Task T-{seq:03d}: {title} for {COURSE_PROJECT_NAME}.",
                priority=prio,
                weight=weight,
                status=status,
                progress_percent=pct,
                lock_version=lock_ver,
                started_at=(now - timedelta(days=15 - seq % 10))
                if status != "not_started"
                else None,
                completed_at=(now - timedelta(days=3)) if status == "completed" else None,
            )
            session.add(task)
            session.flush()
            session.add(TaskAssignee(task_id=task.id, user_id=assignee.id, role="responsible"))
            session.add(
                TaskRequirement(task_id=task.id, requirement_id=req.id, relation_type="implements")
            )
            session.add(TaskMilestone(task_id=task.id, milestone_id=ms.id))
            session.add(
                ProgressEvent(
                    project_id=proj.id,
                    task_id=task.id,
                    actor_id=assignee.id,
                    from_status="not_started",
                    to_status=status,
                    progress_before=0,
                    progress_after=pct,
                    reason=f"Seeded state transition for T-{seq:03d}",
                )
            )
        if session.get(BTaskMeta, task.id) is None:
            session.add(
                BTaskMeta(
                    task_id=task.id, project_id=proj.id, seq=seq, content_version=1, origin="manual"
                )
            )
        if _one(session, BTaskVersion, BTaskVersion.task_id == task.id) is None:
            session.add(
                BTaskVersion(
                    task_id=task.id,
                    project_id=proj.id,
                    version_no=1,
                    snapshot={"title": title, "weight": str(weight), "priority": prio},
                    created_by=lead.id,
                )
            )
        task_crits: list[AcceptanceCriterion] = []
        for c_idx, c_text in enumerate(crit_texts, start=1):
            ckey = f"AC-{c_idx}"
            crit = _one(
                session,
                AcceptanceCriterion,
                AcceptanceCriterion.task_id == task.id,
                AcceptanceCriterion.criterion_key == ckey,
            )
            if crit is None:
                crit = AcceptanceCriterion(
                    task_id=task.id,
                    criterion_key=ckey,
                    text=c_text,
                    weight=1,
                    sort_order=c_idx,
                )
                session.add(crit)
                session.flush()
            task_crits.append(crit)
        criteria_by_task[task.id] = task_crits
        tasks.append(task)

    # Task dependency: T-006 depends on T-001
    if session.get(TaskDependency, (tasks[5].id, tasks[0].id)) is None:
        session.add(
            TaskDependency(
                task_id=tasks[5].id, depends_on_task_id=tasks[0].id, dependency_type="blocks"
            )
        )

    counter = session.get(BProjectCounter, proj.id)
    if counter is None:
        session.add(
            BProjectCounter(project_id=proj.id, requirement_seq=len(reqs), task_seq=len(tasks))
        )
    else:
        counter.requirement_seq = max(counter.requirement_seq, len(reqs))
        counter.task_seq = max(counter.task_seq, len(tasks))

    # Frozen Plan v1
    plan = _one(
        session, PlanVersion, PlanVersion.project_id == proj.id, PlanVersion.version_no == 1
    )
    if plan is None:
        plan = PlanVersion(
            project_id=proj.id,
            version_no=1,
            created_by=lead.id,
            status="frozen",
            snapshot_json={
                "tasks": [str(t.id) for t in tasks],
                "milestones": [str(m.id) for m in milestones],
            },
            confirmed_at=now - timedelta(days=20),
            frozen_at=now - timedelta(days=20),
        )
        session.add(plan)
        session.flush()
    for m in alpha_members:
        pc = _one(
            session,
            PlanConfirmation,
            PlanConfirmation.plan_version_id == plan.id,
            PlanConfirmation.user_id == m.id,
        )
        if pc is None:
            pc = PlanConfirmation(
                plan_version_id=plan.id,
                user_id=m.id,
                status="confirmed",
                comment="Plan v1 tasks and weights confirmed.",
                confirmed_at=now - timedelta(days=20),
            )
            session.add(pc)
            session.flush()
        if session.get(BPlanConfirmationSnapshot, pc.id) is None:
            session.add(
                BPlanConfirmationSnapshot(
                    confirmation_id=pc.id,
                    task_versions={str(t.id): 1 for t in tasks},
                )
            )

    # Project file (SHA-256 + PG LOB)
    logical_file, file_ver, _ = _ensure_project_file_and_receipt(session, proj, lead, now)

    # GitHub + Feishu sync records
    gh_rows = _seed_github_and_summaries(session, proj, alpha_members, tasks, now)
    feishu_msgs = _seed_feishu_and_insights(session, proj, alpha_members, now)

    # Map GitHub activities: 6 commits (indices 0..5), 2 PRs (indices 6,7), 1 CI (index 8)
    pr_101 = gh_rows[6]
    pr_102 = gh_rows[7]
    ci_run = gh_rows[8]

    # Formal evidence on T-001..T-007 + Verification & Acceptance
    # T-001 (lead, completed) -> PR #101 (merged -> deterministic passed!)
    ev1 = _create_evidence_with_snapshot(
        session,
        project=proj,
        task=tasks[0],
        author=lead,
        criteria=criteria_by_task[tasks[0].id],
        title="Merged PR #101: Argon2id Session & OIDC State Binding",
        description="Pull request #101 verified Argon2id authentication and CSRF token enforcement.",
        source_type="github",
        source_url=pr_101.url,
        source_reference_id=None,
        source_identity=f"pull_request:{pr_101.external_id}",
        source_revision=pr_101.revision,
        source_content={
            "kind": "pull_request",
            "external_id": pr_101.external_id,
            "state": "merged",
            "title": pr_101.title,
        },
        source_id_for_json=pr_101.id,
        status="formal",
        now=now,
    )
    _seed_verification_and_acceptance(
        session,
        project=proj,
        task=tasks[0],
        criteria=criteria_by_task[tasks[0].id],
        evidence=ev1,
        assignee=lead,
        completed=True,
        ai_reason="PR #101 is merged and implements Argon2id session and CSRF rotation.",
        now=now,
    )

    # T-002 (lead, completed) -> commit b202 + PR #101
    ev2 = _create_evidence_with_snapshot(
        session,
        project=proj,
        task=tasks[1],
        author=lead,
        criteria=criteria_by_task[tasks[1].id],
        title="GitHub Sync Pipeline & AI Summary Cache (PR #101)",
        description="Read-only GitHub App commit ingestion and English AI summaries verified.",
        source_type="github",
        source_url=pr_101.url,
        source_reference_id=None,
        source_identity=f"pull_request:{pr_101.external_id}:t2",
        source_revision=pr_101.revision,
        source_content={
            "kind": "pull_request",
            "external_id": pr_101.external_id,
            "state": "merged",
            "title": pr_101.title,
        },
        source_id_for_json=pr_101.id,
        status="formal",
        now=now,
    )
    _seed_verification_and_acceptance(
        session,
        project=proj,
        task=tasks[1],
        criteria=criteria_by_task[tasks[1].id],
        evidence=ev2,
        assignee=lead,
        completed=True,
        ai_reason="GitHub activity sync and a_activity_summaries entries verified.",
        now=now,
    )

    # T-003 (dev1, completed) -> Feishu insight + CI run (ci_run deterministic passed!)
    ev3 = _create_evidence_with_snapshot(
        session,
        project=proj,
        task=tasks[2],
        author=dev1,
        criteria=criteria_by_task[tasks[2].id],
        title="CI #48 Green Run: Teacher 5-Hub MorphNav & Approval Queue",
        description="Automated test suite verified MorphNav badge counts and TA read-only guards.",
        source_type="github",
        source_url=ci_run.url,
        source_reference_id=None,
        source_identity=f"ci_run:{ci_run.external_id}",
        source_revision=ci_run.revision,
        source_content={
            "kind": "ci_run",
            "external_id": ci_run.external_id,
            "state": "success",
            "title": ci_run.title,
        },
        source_id_for_json=ci_run.id,
        status="formal",
        now=now,
    )
    _seed_verification_and_acceptance(
        session,
        project=proj,
        task=tasks[2],
        criteria=criteria_by_task[tasks[2].id],
        evidence=ev3,
        assignee=dev1,
        completed=True,
        ai_reason="CI run #48 passed all Teacher 5-Hub and TA RBAC checks.",
        now=now,
    )

    # T-004 (dev2, completed) -> Official SHA-256 project file (deterministic passed!)
    ev4 = _create_evidence_with_snapshot(
        session,
        project=proj,
        task=tasks[3],
        author=dev2,
        criteria=criteria_by_task[tasks[3].id],
        title="Official File v1: GroupProof Architecture Spec (SHA-256)",
        description="Official versioned project file with SHA-256 checksum persisted in PG LOB.",
        source_type="file",
        source_url=None,
        source_reference_id=None,
        source_identity=str(logical_file.id),
        source_revision=str(file_ver.id),
        source_content={
            "provenance": "registered_project_file",
            "file_id": str(logical_file.id),
            "version_id": str(file_ver.id),
            "version_no": 1,
            "title": file_ver.original_name,
            "mime_type": file_ver.mime_type,
            "size_bytes": file_ver.size_bytes,
            "sha256": file_ver.content_hash,
        },
        source_id_for_json=file_ver.id,
        status="formal",
        now=now,
    )
    _seed_verification_and_acceptance(
        session,
        project=proj,
        task=tasks[3],
        criteria=criteria_by_task[tasks[3].id],
        evidence=ev4,
        assignee=dev2,
        completed=True,
        ai_reason="File v1 is designated as official version with valid SHA-256 digest.",
        now=now,
    )

    # T-005 (dev3, completed) -> PR #102 (merged -> deterministic passed!)
    ev5 = _create_evidence_with_snapshot(
        session,
        project=proj,
        task=tasks[4],
        author=dev3,
        criteria=criteria_by_task[tasks[4].id],
        title="Merged PR #102: Contribution v2 Engine & 5-Dim Analytics",
        description="Merged PR #102 verified cross-task equal split and 0% commit/chat weights.",
        source_type="github",
        source_url=pr_102.url,
        source_reference_id=None,
        source_identity=f"pull_request:{pr_102.external_id}",
        source_revision=pr_102.revision,
        source_content={
            "kind": "pull_request",
            "external_id": pr_102.external_id,
            "state": "merged",
            "title": pr_102.title,
        },
        source_id_for_json=pr_102.id,
        status="formal",
        now=now,
    )
    _seed_verification_and_acceptance(
        session,
        project=proj,
        task=tasks[4],
        criteria=criteria_by_task[tasks[4].id],
        evidence=ev5,
        assignee=dev3,
        completed=True,
        ai_reason="PR #102 merged and verified Contribution v2 invariants.",
        now=now,
    )

    # T-006 (lead, pending_verification) -> Ready for 2-step acceptance flow (step 1 done, step 2 ready!)
    ev6 = _create_evidence_with_snapshot(
        session,
        project=proj,
        task=tasks[5],
        author=lead,
        criteria=criteria_by_task[tasks[5].id],
        title="CI #48 & Commit f606a70: Attach-to-Course Endpoint Verification",
        description="Verified Attach-to-Course transaction preserves tasks, evidence, and integrations.",
        source_type="github",
        source_url=ci_run.url,
        source_reference_id=None,
        source_identity=f"ci_run:{ci_run.external_id}:t6",
        source_revision=ci_run.revision,
        source_content={
            "kind": "ci_run",
            "external_id": ci_run.external_id,
            "state": "success",
            "title": ci_run.title,
        },
        source_id_for_json=ci_run.id,
        status="formal",
        now=now,
    )
    _seed_verification_and_acceptance(
        session,
        project=proj,
        task=tasks[5],
        criteria=criteria_by_task[tasks[5].id],
        evidence=ev6,
        assignee=lead,
        completed=False,
        ai_reason="CI #48 passed; attach-course tests verified. Ready for human confirmation.",
        now=now,
    )

    # T-007 (dev1, pending_verification) -> Formal Feishu evidence ready to run AI verification on
    _create_evidence_with_snapshot(
        session,
        project=proj,
        task=tasks[6],
        author=dev1,
        criteria=criteria_by_task[tasks[6].id],
        title="Feishu Sign-Off: Team Plaza Matrix & Ungrouped Pool Verified",
        description="Captured Feishu verification sign-off for CS301 Team Plaza matrix and pool filters.",
        source_type="feishu",
        source_url=None,
        source_reference_id=None,
        source_identity=f"feishu:{feishu_msgs[7].message_id}",
        source_revision=feishu_msgs[7].content_hash,
        source_content={"message_id": feishu_msgs[7].message_id, "text": feishu_msgs[7].text},
        source_id_for_json=feishu_msgs[7].id,
        status="formal",
        now=now,
    )

    # Candidate evidence records on in_progress tasks T-008..T-010
    _create_evidence_with_snapshot(
        session,
        project=proj,
        task=tasks[7],
        author=dev2,
        criteria=criteria_by_task[tasks[7].id],
        title="Candidate Commit d404e50: Shared Task Persistence Across Views",
        description="Candidate commit evidence awaiting final criterion adoption.",
        source_type="github",
        source_url=gh_rows[3].url,
        source_reference_id=None,
        source_identity=f"commit:{gh_rows[3].external_id}",
        source_revision=gh_rows[3].revision,
        source_content={
            "kind": "commit",
            "external_id": gh_rows[3].external_id,
            "title": gh_rows[3].title,
        },
        source_id_for_json=gh_rows[3].id,
        status="candidate",
        now=now,
    )
    _create_evidence_with_snapshot(
        session,
        project=proj,
        task=tasks[8],
        author=dev3,
        criteria=criteria_by_task[tasks[8].id],
        title="Candidate Spec: 7-Chapter English Report & Chart Templates",
        description="Manual candidate evidence summarizing PDF/DOCX report export validation.",
        source_type="manual",
        source_url=None,
        source_reference_id=None,
        source_identity="manual:report-export-draft-1",
        source_revision="1",
        source_content={
            "title": "7-Chapter Report Draft Validation",
            "body": "All 5 SVG/PNG charts verified.",
            "provenance": "user_submitted_manual_content",
        },
        source_id_for_json=None,
        status="candidate",
        now=now,
    )
    _create_evidence_with_snapshot(
        session,
        project=proj,
        task=tasks[9],
        author=lead,
        criteria=criteria_by_task[tasks[9].id],
        title="Candidate Feishu Thread: Dual-Model AI Architecture Consensus",
        description="Candidate Feishu collaboration thread linked to insight drill-down task.",
        source_type="feishu",
        source_url=None,
        source_reference_id=None,
        source_identity=f"feishu:{feishu_msgs[4].message_id}",
        source_revision=feishu_msgs[4].content_hash,
        source_content={"message_id": feishu_msgs[4].message_id, "text": feishu_msgs[4].text},
        source_id_for_json=feishu_msgs[4].id,
        status="candidate",
        now=now,
    )

    # Link a couple of c_activity_records rows for activity triage visibility
    for gh_row, target_task in (
        (gh_rows[0], tasks[0]),
        (gh_rows[2], tasks[2]),
        (gh_rows[3], tasks[7]),
    ):
        if (
            _one(
                session,
                ActivityRecordState,
                ActivityRecordState.project_id == proj.id,
                ActivityRecordState.source_type == "github",
                ActivityRecordState.source_id == gh_row.id,
            )
            is None
        ):
            session.add(
                ActivityRecordState(
                    id=uuid4(),
                    project_id=proj.id,
                    source_type="github",
                    source_id=gh_row.id,
                    source_identity=f"{gh_row.kind}:{gh_row.external_id}",
                    status="candidate",
                    task_id=target_task.id,
                    evidence_id=None,
                )
            )

    # Risks (1 mitigating, 1 closed)
    if _one(session, Risk, Risk.project_id == proj.id) is None:
        r1 = Risk(
            id=uuid4(),
            project_id=proj.id,
            task_id=tasks[8].id,
            milestone_id=ms3.id,
            owner_id=dev3.id,
            title="Report PDF rasterization latency under concurrent exports",
            description="CairoSVG rendering of 5 high-DPI charts may take 1-2s per export under heavy load.",
            level="medium",
            status="mitigating",
            due_at=now + timedelta(days=12),
            lock_version=1,
        )
        r2 = Risk(
            id=uuid4(),
            project_id=proj.id,
            task_id=tasks[0].id,
            milestone_id=ms1.id,
            owner_id=lead.id,
            title="Local .env backslash stripping in shell scripts",
            description="Sourcing .env directly in zsh corrupts STUDENT_ID_PATTERN regex; mitigated via Pydantic loader.",
            level="low",
            status="closed",
            lock_version=1,
        )
        session.add_all([r1, r2])
        session.flush()
        session.add(
            RiskEvent(
                risk_id=r1.id,
                actor_id=dev3.id,
                event_type="mitigate",
                note="Offloaded report generation to Celery report-worker with artifact caching.",
            )
        )
        session.add(
            RiskEvent(
                risk_id=r2.id,
                actor_id=lead.id,
                event_type="close",
                note="Documented safe startup commands in scripts/dev-backend.sh.",
            )
        )

    session.commit()

    # Contribution v2 draft/ready snapshot (idempotent check via current_basis_hash)
    basis_hash = current_basis_hash(session, proj.id)
    latest_snap = session.scalar(
        select(ContributionSnapshot)
        .where(ContributionSnapshot.project_id == proj.id)
        .order_by(ContributionSnapshot.version_no.desc())
        .limit(1)
    )
    if latest_snap is None:
        calculate_contribution(session, proj.id, lead)
        latest_snap = session.scalar(
            select(ContributionSnapshot)
            .where(ContributionSnapshot.project_id == proj.id)
            .order_by(ContributionSnapshot.version_no.desc())
            .limit(1)
        )
    else:
        calc = session.get(ContributionCalculation, latest_snap.calculation_id)
        if calc is None or calc.input_hash != basis_hash:
            calculate_contribution(session, proj.id, lead)
            latest_snap = session.scalar(
                select(ContributionSnapshot)
                .where(ContributionSnapshot.project_id == proj.id)
                .order_by(ContributionSnapshot.version_no.desc())
                .limit(1)
            )
    assert latest_snap is not None

    # 7-chapter English Final Report version
    report = _one(session, Report, Report.project_id == proj.id)
    if report is None:
        report = Report(
            id=uuid4(),
            project_id=proj.id,
            created_by=lead.id,
            status="generated",
            current_format="pdf",
            includes_appendix=True,
            lock_version=1,
        )
        session.add(report)
        session.flush()
    else:
        report.status = "generated"
        report.includes_appendix = True

    snap_v1 = _one(
        session,
        ReportSnapshot,
        ReportSnapshot.report_id == report.id,
        ReportSnapshot.version_no == 1,
    )
    report_data = _build_english_report_snapshot_data(session, proj, 1, now)
    if snap_v1 is None:
        snap_v1 = ReportSnapshot(
            id=uuid4(),
            report_id=report.id,
            created_by=lead.id,
            baseline_version_id=baseline.id,
            plan_version_id=plan.id,
            contribution_snapshot_id=latest_snap.id,
            version_no=1,
            status="generated",
            data_snapshot=report_data,
        )
        session.add(snap_v1)
    else:
        snap_v1.baseline_version_id = baseline.id
        snap_v1.plan_version_id = plan.id
        snap_v1.contribution_snapshot_id = latest_snap.id
        snap_v1.status = "generated"
        snap_v1.data_snapshot = report_data

    session.commit()
    return proj, tasks[5], latest_snap


def seed_en_video_demo(session: Session) -> dict[str, Any]:
    """Seed the complete 100% English local demo dataset idempotently."""
    env = require_seed_environment()
    db_url = validate_local_database_url()
    now = datetime.now(UTC)
    pw_hash = hash_password(DEMO_PASSWORD)

    teacher = _ensure_user(
        session,
        username="demo-en-teacher",
        name="Prof. Lin Chen",
        email="demo.teacher@must.edu.mo",
        global_role="teacher",
        requested_identity="teacher",
        avatar_color="#dce9ff",
        now=now,
        password_hash=pw_hash,
    )
    ta = _ensure_user(
        session,
        username="demo-en-ta",
        name="Alex Wu",
        email="demo.ta@must.edu.mo",
        global_role="ta",
        requested_identity="teacher",
        avatar_color="#e0f2fe",
        now=now,
        password_hash=pw_hash,
    )

    lead = _ensure_user(
        session,
        username="demo-en-lead",
        name="Zijie Zhuo",
        email="demo.lead@student.must.edu.mo",
        student_id="1240020101",
        global_role="student",
        requested_identity="student",
        github_username="ZZJ1977",
        feishu_account="ou_en_lead",
        avatar_color="#dcf4eb",
        now=now,
        password_hash=pw_hash,
    )
    dev1 = _ensure_user(
        session,
        username="demo-en-dev1",
        name="Yuantai Zheng",
        email="demo.dev1@student.must.edu.mo",
        student_id="1240020102",
        global_role="student",
        requested_identity="student",
        github_username="zhengyuantai",
        feishu_account="ou_en_dev1",
        avatar_color="#ede3fa",
        now=now,
        password_hash=pw_hash,
    )
    dev2 = _ensure_user(
        session,
        username="demo-en-dev2",
        name="Kaijing Yang",
        email="demo.dev2@student.must.edu.mo",
        student_id="1240020103",
        global_role="student",
        requested_identity="student",
        github_username="yangkaijing",
        feishu_account="ou_en_dev2",
        avatar_color="#fef3c7",
        now=now,
        password_hash=pw_hash,
    )
    dev3 = _ensure_user(
        session,
        username="demo-en-dev3",
        name="Xingyu Lin",
        email="demo.dev3@student.must.edu.mo",
        student_id="1240020104",
        global_role="student",
        requested_identity="student",
        github_username="linxingyu",
        feishu_account="ou_en_dev3",
        avatar_color="#ffe4e6",
        now=now,
        password_hash=pw_hash,
    )

    nova1 = _ensure_user(
        session,
        username="demo-en-nova1",
        name="Chloe Tan",
        email="demo.nova1@student.must.edu.mo",
        student_id="1240020201",
        global_role="student",
        requested_identity="student",
        avatar_color="#d1fae5",
        now=now,
        password_hash=pw_hash,
    )
    nova2 = _ensure_user(
        session,
        username="demo-en-nova2",
        name="Daniel Ho",
        email="demo.nova2@student.must.edu.mo",
        student_id="1240020202",
        global_role="student",
        requested_identity="student",
        avatar_color="#e0e7ff",
        now=now,
        password_hash=pw_hash,
    )

    pool1 = _ensure_user(
        session,
        username="demo-en-pool1",
        name="Maya Wong",
        email="demo.pool1@student.must.edu.mo",
        student_id="1240020301",
        global_role="student",
        requested_identity="student",
        avatar_color="#f3e8ff",
        now=now,
        password_hash=pw_hash,
    )
    pool2 = _ensure_user(
        session,
        username="demo-en-pool2",
        name="Ethan Lam",
        email="demo.pool2@student.must.edu.mo",
        student_id="1240020302",
        global_role="student",
        requested_identity="student",
        avatar_color="#ffedd5",
        now=now,
        password_hash=pw_hash,
    )

    applicant = _ensure_user(
        session,
        username="demo-en-applicant",
        name="Sofia Kwok",
        email="demo.applicant@student.must.edu.mo",
        student_id="1240020401",
        global_role="student",
        requested_identity="student",
        avatar_color="#fce7f3",
        now=now,
        password_hash=pw_hash,
    )

    _ensure_github_identity(session, lead, 99000101, "ZZJ1977", now)
    _ensure_github_identity(session, dev1, 99000102, "zhengyuantai", now)
    _ensure_github_identity(session, dev2, 99000103, "yangkaijing", now)
    _ensure_github_identity(session, dev3, 99000104, "linxingyu", now)

    alpha_members = [lead, dev1, dev2, dev3]
    enrolled_students = [*alpha_members, nova1, nova2, pool1, pool2]

    course, _b_rule, d_rule = _ensure_course(
        session, teacher, ta, enrolled_students, applicant, now
    )

    alpha_group = _ensure_group(
        session,
        course=course,
        name="Team Alpha",
        direction="Evidence-driven engineering collaboration & AI verification",
        leader=lead,
        members=alpha_members,
    )
    nova_group = _ensure_group(
        session,
        course=course,
        name="Team Nova",
        direction="Campus smart learning analytics & peer review dashboard",
        leader=nova1,
        members=[nova1, nova2],
    )

    _seed_nova_project(session, course, nova_group, nova1, nova2, d_rule, now)
    alpha_project, pending_task, contrib_snapshot = _seed_alpha_project(
        session, course, alpha_group, alpha_members, d_rule, now
    )
    independent_project = _seed_independent_project(session, lead, now)
    session.commit()

    # Final verification counts
    task_count = session.scalar(
        select(func.count()).select_from(Task).where(Task.project_id == alpha_project.id)
    )
    module_count = session.scalar(
        select(func.count())
        .select_from(FunctionalModule)
        .where(FunctionalModule.project_id == alpha_project.id)
    )
    milestone_count = session.scalar(
        select(func.count()).select_from(Milestone).where(Milestone.project_id == alpha_project.id)
    )
    evidence_count = session.scalar(
        select(func.count()).select_from(Evidence).where(Evidence.project_id == alpha_project.id)
    )
    pending_joins = session.scalar(
        select(func.count())
        .select_from(BCourseJoinRequest)
        .where(
            BCourseJoinRequest.course_id == course.id,
            BCourseJoinRequest.status == "pending",
        )
    )

    return {
        "environment": env,
        "database_host": urlsplit(db_url).hostname or "",
        "password": DEMO_PASSWORD,
        "courseId": str(course.id),
        "courseCode": COURSE_CODE,
        "inviteCode": INVITE_CODE,
        "projectId": str(alpha_project.id),
        "independentProjectId": str(independent_project.id),
        "pendingVerificationTaskId": str(pending_task.id),
        "contributionSnapshotId": str(contrib_snapshot.id),
        "teacherUsername": teacher.username,
        "taUsername": ta.username,
        "leadUsername": lead.username,
        "moduleCount": int(module_count or 0),
        "taskCount": int(task_count or 0),
        "milestoneCount": int(milestone_count or 0),
        "evidenceCount": int(evidence_count or 0),
        "pendingJoinCount": int(pending_joins or 0),
    }


def main() -> None:
    require_seed_environment()
    validate_local_database_url()
    with SessionLocal() as session:
        summary = seed_en_video_demo(session)
        for key, value in summary.items():
            print(f"{key}={value}")


if __name__ == "__main__":
    main()
