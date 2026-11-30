"""Unified single-confirmation planning service ("合并一次确认").

Combines requirement baseline confirmation and task plan confirmation into one
atomic workflow while keeping existing tables and zero schema migrations:
- Auto-populates empty scope and missing module owners before submission.
- Supports optional one-click weight rebalance on submit.
- Exempts 0-task members from blocking confirmation/freeze.
- Immediately freezes solo / single-required-member projects on submit.
- Supports leader force-freeze with reason while keeping unconfirmed members
  visibly pending for late sign-off (补签).
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.db.models import (
    BaselineConfirmation,
    BaselineVersion,
    FunctionalModule,
    Milestone,
    PlanConfirmation,
    PlanVersion,
    Project,
    ProjectMember,
    User,
)
from app.modules.a import permissions
from app.modules.a.audit import record_audit
from app.modules.a.inbox import create_action_item, notify
from app.modules.a.models import ActionItem
from app.modules.b import (
    ai_blueprint_service,
    baseline_service,
    planning_service,
    requirements_service,
)
from app.modules.b.common import lock_project_for_write, now
from app.modules.b.models import BPlanConfirmationSnapshot
from app.modules.b.planning_schemas import (
    UnifiedConfirmationItemOut,
    UnifiedForceFreezeRequest,
    UnifiedPlanningCountsOut,
    UnifiedPlanningIssueOut,
    UnifiedPlanningStatusOut,
    UnifiedSubmitRequest,
)


def _latest_active_baseline(
    session: Session, project_id: UUID, *, lock: bool = False
) -> BaselineVersion | None:
    stmt = (
        select(BaselineVersion)
        .where(
            BaselineVersion.project_id == project_id,
            BaselineVersion.status != "archived",
        )
        .order_by(BaselineVersion.version_no.desc())
        .limit(1)
    )
    if lock:
        stmt = stmt.with_for_update()
    return session.scalar(stmt.execution_options(populate_existing=True))


def _active_members(session: Session, project_id: UUID) -> list[ProjectMember]:
    return list(
        session.scalars(
            select(ProjectMember)
            .where(ProjectMember.project_id == project_id, ProjectMember.left_at.is_(None))
            .order_by(ProjectMember.joined_at, ProjectMember.user_id)
            .execution_options(populate_existing=True)
        )
    )


def _validate_substantive(
    session: Session, project_id: UUID, facts: planning_service.Facts
) -> list[UnifiedPlanningIssueOut]:
    issues = [
        UnifiedPlanningIssueOut(code=i.code, message=i.message)
        for i in planning_service._issues(session, project_id, facts)
    ]
    open_conflicts = requirements_service.open_conflict_count(session, project_id)
    if open_conflicts > 0:
        issues.append(
            UnifiedPlanningIssueOut(
                code="conflicts_unresolved",
                message=f"还有 {open_conflicts} 个需求冲突未处理。",
            )
        )
    return issues


def _is_force_frozen(
    baseline: BaselineVersion | None, plan: PlanVersion | None
) -> tuple[bool, str | None]:
    for row in (baseline, plan):
        if row is not None and row.status == "frozen" and isinstance(row.snapshot_json, dict):
            if row.snapshot_json.get("force_frozen"):
                reason = row.snapshot_json.get("force_freeze_reason")
                return True, str(reason) if reason else None
    return False, None


def _upsert_plan_confirmation(
    session: Session,
    plan: PlanVersion,
    user_id: UUID,
    my_versions: dict[str, int],
    moment: datetime,
) -> None:
    row = session.scalar(
        select(PlanConfirmation)
        .where(PlanConfirmation.plan_version_id == plan.id, PlanConfirmation.user_id == user_id)
        .with_for_update()
    )
    if row is None:
        row = PlanConfirmation(
            id=uuid4(),
            plan_version_id=plan.id,
            user_id=user_id,
            status="confirmed",
            confirmed_at=moment,
        )
        session.add(row)
        session.flush()
    else:
        row.status = "confirmed"
        row.confirmed_at = moment
        session.flush()
    snap = session.get(BPlanConfirmationSnapshot, row.id)
    if snap is None:
        session.add(BPlanConfirmationSnapshot(confirmation_id=row.id, task_versions=my_versions))
    else:
        snap.task_versions = my_versions
    session.flush()


def _upsert_baseline_confirmation(
    session: Session,
    baseline: BaselineVersion,
    user_id: UUID,
    *,
    status: str,
    moment: datetime | None,
    comment: str | None = None,
) -> None:
    row = session.scalar(
        select(BaselineConfirmation)
        .where(
            BaselineConfirmation.baseline_version_id == baseline.id,
            BaselineConfirmation.user_id == user_id,
        )
        .with_for_update()
    )
    if row is None:
        session.add(
            BaselineConfirmation(
                id=uuid4(),
                baseline_version_id=baseline.id,
                user_id=user_id,
                status=status,
                confirmed_at=moment if status == "confirmed" else None,
                comment=comment,
            )
        )
    else:
        row.status = status
        if status == "confirmed":
            row.confirmed_at = moment
        if comment is not None:
            row.comment = comment
    session.flush()


def _create_draft_baseline(
    session: Session,
    user: User,
    project: Project,
    members: list[ProjectMember],
    facts: planning_service.Facts,
    moment: datetime,
) -> BaselineVersion:
    # Archive any previous non-frozen draft baseline so version numbers stay clean.
    session.execute(
        update(BaselineVersion)
        .where(BaselineVersion.project_id == project.id, BaselineVersion.status == "draft")
        .values(status="archived", lock_version=BaselineVersion.lock_version + 1)
    )
    version_no = (
        session.scalar(
            select(func.max(BaselineVersion.version_no)).where(
                BaselineVersion.project_id == project.id
            )
        )
        or 0
    ) + 1
    baseline = BaselineVersion(
        id=uuid4(),
        project_id=project.id,
        version_no=version_no,
        created_by=user.id,
        status="draft",
        snapshot_json=baseline_service._snapshot(session, project, version_no),
        lock_version=0,
    )
    session.add(baseline)
    session.flush()
    for pm in members:
        task_count = len(planning_service._my_versions(facts, pm.user_id))
        if pm.user_id == user.id:
            status, confirmed_at, comment = "confirmed", moment, None
        elif task_count == 0:
            status, confirmed_at, comment = "confirmed", moment, "exempt:no_tasks"
        else:
            status, confirmed_at, comment = "pending", None, None
        session.add(
            BaselineConfirmation(
                id=uuid4(),
                baseline_version_id=baseline.id,
                user_id=pm.user_id,
                status=status,
                confirmed_at=confirmed_at,
                comment=comment,
            )
        )
    session.flush()
    return baseline


def _freeze_both(
    session: Session,
    user: User,
    project: Project,
    baseline: BaselineVersion | None,
    plan: PlanVersion | None,
    facts: planning_service.Facts,
    *,
    forced: bool,
    reason: str | None = None,
    request=None,
) -> None:
    if baseline is not None and baseline.status != "frozen":
        baseline_service._freeze(
            session, project, baseline, user, forced=forced, reason=reason, request=request
        )
    elif project.setup_status != "frozen":
        project.setup_status = "frozen"
        project.lock_version += 1
        session.flush()

    if plan is not None and plan.status != planning_service.FROZEN:
        if baseline is not None and isinstance(plan.snapshot_json, dict):
            plan.snapshot_json = {
                **plan.snapshot_json,
                "baseline_version_id": str(baseline.id),
                "baseline_version_no": baseline.version_no,
            }
        planning_service._freeze_plan_row(
            session, user, project, plan, facts, forced=forced, reason=reason
        )
        for member_id in planning_service._members(session, project.id):
            notify(
                session,
                recipient=member_id,
                category="project",
                title=f"「{project.name}」的规划方案已冻结",
                description=(
                    f"组长强制冻结，原因：{reason}"[:2000]
                    if forced and reason
                    else "全部负责任务的组员已确认，可以开始执行任务。"
                ),
                target={"kind": "plan", "id": project.id, "project_id": project.id},
                dedupe_key=f"b:unified-frozen:{plan.id}",
            )
    session.flush()


def _root_weight_sum(facts: planning_service.Facts) -> int:
    roots = [t for t in facts.tasks if t.parent_task_id is None]
    planned_roots = [
        t
        for t in roots
        if (facts.meta[t.id].origin if t.id in facts.meta else "manual") != "ai_code"
    ]
    checked = planned_roots if (planned_roots and len(planned_roots) < len(roots)) else roots
    return sum(int(t.weight) for t in checked)


def unified_status(session: Session, user: User, project_id: UUID) -> UnifiedPlanningStatusOut:
    relation = permissions.require_project_read(session, user, project_id)
    project = session.get(Project, project_id, populate_existing=True)
    assert project is not None
    baseline = _latest_active_baseline(session, project_id)
    plan = planning_service._latest_plan(session, project_id)
    facts = planning_service._facts(session, project_id)
    members = _active_members(session, project_id)

    plan_status = (
        "none"
        if plan is None
        else ("frozen" if plan.status == planning_service.FROZEN else "draft")
    )
    baseline_status = project.setup_status

    if baseline_status == "frozen" and plan_status == "frozen":
        state = "frozen"
    elif project.course_id is None and plan_status == "frozen":
        state = "frozen"
    elif baseline_status == "pending_confirmation":
        state = "pending_confirmation"
    else:
        state = "draft"

    force_frozen, force_freeze_reason = (
        _is_force_frozen(baseline, plan) if state == "frozen" else (False, None)
    )

    module_count = (
        session.scalar(
            select(func.count())
            .select_from(FunctionalModule)
            .where(FunctionalModule.project_id == project_id)
        )
        or 0
    )
    req_count = len(planning_service._included_requirements(session, project_id))
    open_conflicts = requirements_service.open_conflict_count(session, project_id)
    milestone_count = (
        session.scalar(
            select(func.count()).select_from(Milestone).where(Milestone.project_id == project_id)
        )
        or 0
    )
    counts = UnifiedPlanningCountsOut(
        modules=module_count,
        requirements=req_count,
        open_conflicts=open_conflicts,
        milestones=milestone_count,
        tasks=len(facts.tasks),
        root_weight_sum=_root_weight_sum(facts),
    )

    issues = _validate_substantive(session, project_id, facts)

    plan_confs: dict[UUID, PlanConfirmation] = {}
    plan_snaps: dict[UUID, dict] = {}
    if plan is not None:
        plan_confs = {
            r.user_id: r
            for r in session.scalars(
                select(PlanConfirmation)
                .where(PlanConfirmation.plan_version_id == plan.id)
                .execution_options(populate_existing=True)
            )
        }
        if plan_confs:
            plan_snaps = {
                s.confirmation_id: s.task_versions
                for s in session.scalars(
                    select(BPlanConfirmationSnapshot)
                    .where(
                        BPlanConfirmationSnapshot.confirmation_id.in_(
                            [r.id for r in plan_confs.values()]
                        )
                    )
                    .execution_options(populate_existing=True)
                )
            }

    base_confs: dict[UUID, BaselineConfirmation] = {}
    if baseline is not None:
        base_confs = {
            r.user_id: r
            for r in session.scalars(
                select(BaselineConfirmation)
                .where(BaselineConfirmation.baseline_version_id == baseline.id)
                .execution_options(populate_existing=True)
            )
        }

    users = (
        {
            u.id: u
            for u in session.scalars(
                select(User).where(User.id.in_([pm.user_id for pm in members]))
            )
        }
        if members
        else {}
    )

    confirmations: list[UnifiedConfirmationItemOut] = []
    for pm in members:
        u = users.get(pm.user_id)
        display_name = (u.name or u.username or "组员") if u else "组员"
        my_versions = planning_service._my_versions(facts, pm.user_id)
        task_count = len(my_versions)
        required = task_count > 0

        if not required:
            item_status = "exempt"
            confirmed_at = None
        else:
            p_row = plan_confs.get(pm.user_id)
            p_snap = plan_snaps.get(p_row.id) if p_row is not None else None
            b_row = base_confs.get(pm.user_id)

            p_confirmed = p_row is not None and p_row.status == "confirmed"
            p_stale = p_confirmed and plan_status != "frozen" and p_snap != my_versions
            p_ok = p_confirmed and (plan_status == "frozen" or p_snap == my_versions)
            b_ok = baseline is None or (b_row is not None and b_row.status == "confirmed")

            if state == "draft":
                if p_ok:
                    item_status = "confirmed"
                    confirmed_at = p_row.confirmed_at if p_row else None
                elif p_stale:
                    item_status = "stale"
                    confirmed_at = None
                else:
                    item_status = "pending"
                    confirmed_at = None
            else:
                if p_stale:
                    item_status = "stale"
                    confirmed_at = None
                elif b_ok and (plan is None or p_ok):
                    item_status = "confirmed"
                    times = [
                        dt
                        for dt in (
                            b_row.confirmed_at if b_row else None,
                            p_row.confirmed_at if p_row else None,
                        )
                        if dt is not None
                    ]
                    confirmed_at = max(times) if times else None
                else:
                    item_status = "pending"
                    confirmed_at = None

        confirmations.append(
            UnifiedConfirmationItemOut(
                member_id=str(pm.id),
                user_id=str(pm.user_id),
                display_name=display_name,
                role="leader" if pm.role == "leader" else "member",
                task_count=task_count,
                required=required,
                status=item_status,  # type: ignore[arg-type]
                confirmed_at=confirmed_at,
            )
        )

    writable = relation.member and not relation.read_only
    my_conf = next((c for c in confirmations if c.user_id == str(user.id)), None)

    can_submit = writable and relation.leader and state == "draft" and len(issues) == 0
    can_confirm = (
        writable
        and my_conf is not None
        and my_conf.required
        and my_conf.status in ("pending", "stale")
        and (state == "pending_confirmation" or (state == "frozen" and force_frozen))
    )
    can_force_freeze = writable and relation.leader and state != "frozen" and len(issues) == 0
    can_start_execution = writable and (
        state == "frozen"
        or (
            state == "pending_confirmation"
            and my_conf is not None
            and my_conf.status in ("confirmed", "exempt")
        )
    )

    return UnifiedPlanningStatusOut(
        state=state,  # type: ignore[arg-type]
        baseline_status=baseline_status,  # type: ignore[arg-type]
        plan_status=plan_status,  # type: ignore[arg-type]
        counts=counts,
        issues=issues,
        can_submit=can_submit,
        can_confirm=can_confirm,
        can_force_freeze=can_force_freeze,
        can_start_execution=can_start_execution,
        force_frozen=force_frozen,
        force_freeze_reason=force_freeze_reason,
        confirmations=confirmations,
    )


def submit(
    session: Session,
    user: User,
    project_id: UUID,
    cmd: UnifiedSubmitRequest,
    request=None,
) -> UnifiedPlanningStatusOut:
    project = lock_project_for_write(session, user, project_id, leader=True).project
    if project.setup_status == "pending_confirmation":
        if cmd.force_freeze:
            return force_freeze(
                session,
                user,
                project_id,
                UnifiedForceFreezeRequest(reason=(cmd.reason or "").strip()),
                request=request,
            )
        raise ApiError(409, "PLANNING_IN_CONFIRMATION", "规划已提交，正在等待组员确认。")

    plan = planning_service._latest_plan(session, project.id, lock=True)
    if (
        project.setup_status == "frozen"
        and plan is not None
        and plan.status == planning_service.FROZEN
    ):
        raise ApiError(409, "PLANNING_ALREADY_FROZEN", "规划已经冻结。")

    reason: str | None = None
    if cmd.force_freeze:
        reason = (cmd.reason or "").strip()
        if len(reason) < 2:
            raise ApiError(
                422,
                "REASON_REQUIRED",
                "强制冻结请填写至少 2 个字的原因。",
                details={"field": "reason"},
            )

    if plan is None:
        plan = planning_service._new_draft(session, project, user, based_on=None)

    # Auto-fill empty scope and missing module owners before validation & snapshotting
    ai_blueprint_service.auto_fill_scope_and_module_owners(session, project, user.id)

    if cmd.auto_rebalance and plan.status == planning_service.DRAFT:
        planning_service._rebalance_plan_weights(
            session, user, project, plan, request=request, record_event=True
        )

    facts = planning_service._facts(session, project.id)
    issues = _validate_substantive(session, project.id, facts)
    if issues:
        raise ApiError(
            409,
            "PLANNING_NOT_READY",
            issues[0].message,
            details={"issues": [i.model_dump(mode="json") for i in issues]},
        )

    moment = now()
    members = _active_members(session, project.id)
    baseline = _latest_active_baseline(session, project.id, lock=True)
    if project.setup_status != "frozen":
        baseline = _create_draft_baseline(session, user, project, members, facts, moment)

    _upsert_plan_confirmation(
        session, plan, user.id, planning_service._my_versions(facts, user.id), moment
    )

    required_pending = [
        pm.user_id
        for pm in members
        if pm.user_id != user.id and len(planning_service._my_versions(facts, pm.user_id)) > 0
    ]

    if not required_pending or cmd.force_freeze:
        forced = bool(cmd.force_freeze and required_pending)
        _freeze_both(
            session,
            user,
            project,
            baseline,
            plan,
            facts,
            forced=forced,
            reason=reason if forced else None,
            request=request,
        )
        if forced:
            for uid in required_pending:
                notify(
                    session,
                    recipient=uid,
                    category="project",
                    title=f"组长强制冻结了「{project.name}」的规划方案",
                    description=f"你还没有确认，可在规划页补签。原因：{reason}"[:2000],
                    target={"kind": "plan", "id": project.id, "project_id": project.id},
                    dedupe_key=f"b:unified-forced:{plan.id}:{uid}",
                )
            record_audit(
                session,
                actor=user,
                action="project.planning.force_frozen",
                target=("plan_version", plan.id),
                project_id=project.id,
                course_id=project.course_id,
                after={
                    "baseline_id": str(baseline.id) if baseline else None,
                    "plan_id": str(plan.id),
                    "unconfirmed": [str(uid) for uid in required_pending],
                },
                reason=reason,
                request=request,
            )
        else:
            record_audit(
                session,
                actor=user,
                action="project.planning.frozen",
                target=("plan_version", plan.id),
                project_id=project.id,
                course_id=project.course_id,
                after={
                    "baseline_id": str(baseline.id) if baseline else None,
                    "plan_id": str(plan.id),
                    "tasks": len(facts.tasks),
                },
                request=request,
            )
    else:
        # Transition to pending_confirmation; record submitted task snapshot so confirmed
        # members (starting with the leader) can immediately execute tasks in C.
        plan.snapshot_json = {
            **(plan.snapshot_json if isinstance(plan.snapshot_json, dict) else {}),
            "submitted_for_confirmation": True,
            "tasks": [
                {
                    "id": str(t.id),
                    "code": facts.code(t.id),
                    "content_version": facts.content_version(t.id),
                    **planning_service._task_snapshot(facts, t),
                }
                for t in facts.tasks
            ],
            "baseline_version_id": str(baseline.id) if baseline else None,
            "baseline_version_no": baseline.version_no if baseline else None,
        }
        plan.lock_version += 1
        project.setup_status = "pending_confirmation"
        project.setup_step = max(project.setup_step, 5)
        project.lock_version += 1
        session.flush()
        for uid in required_pending:
            if baseline is not None:
                create_action_item(
                    session,
                    recipient=uid,
                    category="task",
                    title=f"请确认「{project.name}」的项目规划与任务分工",
                    description="确认你的任务分配后即可立即开始执行；全员确认后方案自动冻结。",
                    target={"kind": "plan", "id": project.id, "project_id": project.id},
                    source_key=baseline_service.confirm_source_key(baseline.id),
                )
            notify(
                session,
                recipient=uid,
                category="project",
                title=f"请确认「{project.name}」的项目规划与任务分工",
                description="组长已提交统一规划，请进入规划页确认你的任务分配。",
                target={"kind": "plan", "id": project.id, "project_id": project.id},
                dedupe_key=f"b:unified-submit:{plan.id}:{uid}",
            )
        record_audit(
            session,
            actor=user,
            action="project.planning.submitted",
            target=("plan_version", plan.id),
            project_id=project.id,
            course_id=project.course_id,
            after={
                "baseline_id": str(baseline.id) if baseline else None,
                "plan_id": str(plan.id),
                "required_confirmers": [str(uid) for uid in required_pending],
            },
            request=request,
        )

    session.flush()
    return unified_status(session, user, project.id)


def confirm(
    session: Session,
    user: User,
    project_id: UUID,
    request=None,
) -> UnifiedPlanningStatusOut:
    project = lock_project_for_write(session, user, project_id).project
    baseline = _latest_active_baseline(session, project.id, lock=True)
    plan = planning_service._latest_plan(session, project.id, lock=True)
    forced, _ = _is_force_frozen(baseline, plan)

    if project.setup_status in {"not_initialized", "draft"} and not forced:
        raise ApiError(409, "PLANNING_NOT_SUBMITTED", "组长尚未提交规划，暂无法确认。")

    facts = planning_service._facts(session, project.id)
    moment = now()

    if baseline is not None:
        _upsert_baseline_confirmation(session, baseline, user.id, status="confirmed", moment=moment)
        session.execute(
            update(ActionItem)
            .where(
                ActionItem.recipient_id == user.id,
                ActionItem.source_key == baseline_service.confirm_source_key(baseline.id),
                ActionItem.status == "pending",
            )
            .values(status="completed", closed_at=moment, closed_by=user.id)
        )

    if plan is not None:
        _upsert_plan_confirmation(
            session, plan, user.id, planning_service._my_versions(facts, user.id), moment
        )

    late_signoff = project.setup_status == "frozen"
    record_audit(
        session,
        actor=user,
        action="project.planning.confirmed",
        target=("plan_version", plan.id) if plan else ("project", project.id),
        project_id=project.id,
        course_id=project.course_id,
        after={"late_signoff": late_signoff},
        request=request,
    )
    session.flush()

    if project.setup_status == "pending_confirmation":
        members = _active_members(session, project.id)
        required_ids = [
            pm.user_id
            for pm in members
            if len(planning_service._my_versions(facts, pm.user_id)) > 0
        ]
        all_confirmed = True
        for uid in required_ids:
            if baseline is not None:
                b_row = session.scalar(
                    select(BaselineConfirmation).where(
                        BaselineConfirmation.baseline_version_id == baseline.id,
                        BaselineConfirmation.user_id == uid,
                    )
                )
                if b_row is None or b_row.status != "confirmed":
                    all_confirmed = False
                    break
            if plan is not None:
                p_row = session.scalar(
                    select(PlanConfirmation).where(
                        PlanConfirmation.plan_version_id == plan.id,
                        PlanConfirmation.user_id == uid,
                    )
                )
                if p_row is None or p_row.status != "confirmed":
                    all_confirmed = False
                    break
        if all_confirmed:
            _freeze_both(
                session,
                user,
                project,
                baseline,
                plan,
                facts,
                forced=False,
                request=request,
            )
            record_audit(
                session,
                actor=user,
                action="project.planning.frozen",
                target=("plan_version", plan.id) if plan else ("project", project.id),
                project_id=project.id,
                course_id=project.course_id,
                after={
                    "baseline_id": str(baseline.id) if baseline else None,
                    "plan_id": str(plan.id) if plan else None,
                    "tasks": len(facts.tasks),
                },
                request=request,
            )
            session.flush()

    return unified_status(session, user, project.id)


def force_freeze(
    session: Session,
    user: User,
    project_id: UUID,
    cmd: UnifiedForceFreezeRequest,
    request=None,
) -> UnifiedPlanningStatusOut:
    reason = (cmd.reason or "").strip()
    if len(reason) < 2:
        raise ApiError(
            422,
            "REASON_REQUIRED",
            "强制冻结请填写至少 2 个字的原因。",
            details={"field": "reason"},
        )

    project = lock_project_for_write(session, user, project_id, leader=True).project
    baseline = _latest_active_baseline(session, project.id, lock=True)
    plan = planning_service._latest_plan(session, project.id, lock=True)

    if (
        project.setup_status == "frozen"
        and plan is not None
        and plan.status == planning_service.FROZEN
    ):
        raise ApiError(409, "PLANNING_ALREADY_FROZEN", "规划已经冻结。")

    if plan is None:
        plan = planning_service._new_draft(session, project, user, based_on=None)

    ai_blueprint_service.auto_fill_scope_and_module_owners(session, project, user.id)
    facts = planning_service._facts(session, project.id)
    issues = _validate_substantive(session, project.id, facts)
    if issues:
        raise ApiError(
            409,
            "PLANNING_NOT_READY",
            issues[0].message,
            details={"issues": [i.model_dump(mode="json") for i in issues]},
        )

    moment = now()
    members = _active_members(session, project.id)
    if baseline is None:
        baseline = _create_draft_baseline(session, user, project, members, facts, moment)
    else:
        _upsert_baseline_confirmation(session, baseline, user.id, status="confirmed", moment=moment)

    _upsert_plan_confirmation(
        session, plan, user.id, planning_service._my_versions(facts, user.id), moment
    )

    # Identify unconfirmed required members (leave them visibly pending for late 补签)
    unconfirmed_required: list[UUID] = []
    for pm in members:
        if len(planning_service._my_versions(facts, pm.user_id)) == 0:
            continue
        b_row = session.scalar(
            select(BaselineConfirmation).where(
                BaselineConfirmation.baseline_version_id == baseline.id,
                BaselineConfirmation.user_id == pm.user_id,
            )
        )
        p_row = session.scalar(
            select(PlanConfirmation).where(
                PlanConfirmation.plan_version_id == plan.id,
                PlanConfirmation.user_id == pm.user_id,
            )
        )
        if not (
            b_row is not None
            and b_row.status == "confirmed"
            and p_row is not None
            and p_row.status == "confirmed"
        ):
            unconfirmed_required.append(pm.user_id)

    _freeze_both(
        session,
        user,
        project,
        baseline,
        plan,
        facts,
        forced=True,
        reason=reason,
        request=request,
    )

    for uid in unconfirmed_required:
        notify(
            session,
            recipient=uid,
            category="project",
            title=f"组长强制冻结了「{project.name}」的规划方案",
            description=f"你还没有确认，可在规划页补签。原因：{reason}"[:2000],
            target={"kind": "plan", "id": project.id, "project_id": project.id},
            dedupe_key=f"b:unified-forced:{plan.id}:{uid}",
        )

    record_audit(
        session,
        actor=user,
        action="project.planning.force_frozen",
        target=("plan_version", plan.id),
        project_id=project.id,
        course_id=project.course_id,
        after={
            "baseline_id": str(baseline.id),
            "plan_id": str(plan.id),
            "unconfirmed": [str(uid) for uid in unconfirmed_required],
        },
        reason=reason,
        request=request,
    )
    session.flush()
    return unified_status(session, user, project.id)
