# ruff: noqa: E501
"""Weekly student upload progress aggregation, AI summary hook, and A4 PDF report rendering."""

from __future__ import annotations

import re
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from io import BytesIO
from typing import Any, Literal, Protocol
from uuid import UUID
from xml.sax.saxutils import escape as xml_escape

from pydantic import BaseModel
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import (
    HRFlowable,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)
from sqlalchemy import func, select
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.orm import Session

from app.db.models.core import (
    Course,
    CourseMember,
    GroupMember,
    ProgressEvent,
    Project,
    ProjectGroup,
    Task,
    TaskAssignee,
    User,
)
from app.modules.a.models import GithubActivity, GithubUserLink
from app.modules.c.files_models import FileVersion, LogicalFile

_XML_ILLEGAL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_PDF_FONT_REGISTERED = False


class WeeklyAISummaryDTO(BaseModel):
    status: Literal["pending_ai_integration", "generated"]
    provider: str | None = None
    summary_text: str
    highlights: list[str]
    attention_needed: list[str]


class WeeklyStudentUploadDTO(BaseModel):
    user_id: UUID
    name: str
    student_number: str | None = None
    group_name: str | None = None
    weekly_progress_events: int
    weekly_file_versions: int
    weekly_github_events: int
    weekly_completed_tasks: int
    total_weekly_uploads: int
    latest_upload_at: datetime | None = None
    recent_items: list[str]


class WeeklyGroupProgressDTO(BaseModel):
    group_id: UUID
    group_name: str
    project_name: str | None = None
    progress_percent: int | None = None
    weekly_upload_count: int
    completed_tasks: int
    total_tasks: int
    risk_level: str | None = None


class WeeklyProgressBriefDTO(BaseModel):
    course_id: UUID
    course_name: str
    period_start: datetime
    period_end: datetime
    generated_at: datetime
    total_students: int
    active_students_this_week: int
    total_weekly_uploads: int
    groups: list[WeeklyGroupProgressDTO]
    students: list[WeeklyStudentUploadDTO]
    ai_summary: WeeklyAISummaryDTO


class WeeklyProgressAISummarizer(Protocol):
    """Pluggable interface for summarizing weekly class progress into a structured brief."""

    def summarize(self, brief_payload: dict[str, Any]) -> WeeklyAISummaryDTO: ...


class PlaceholderWeeklyAISummarizer:
    """Default rule-based summary placeholder until an external AI provider is wired."""

    def summarize(self, brief_payload: dict[str, Any]) -> WeeklyAISummaryDTO:
        course_name = str(brief_payload.get("course_name") or "当前班级")
        total_students = int(brief_payload.get("total_students") or 0)
        active_students = int(brief_payload.get("active_students_this_week") or 0)
        total_uploads = int(brief_payload.get("total_weekly_uploads") or 0)
        groups = list(brief_payload.get("groups") or [])
        students = list(brief_payload.get("students") or [])

        summary_text = (
            f"近 7 天课程「{course_name}」共有 {total_students} 名在册学生，"
            f"其中 {active_students} 人产生上传或推进记录，累计本周上传/推进 {total_uploads} 次"
            "（统计范围涵盖进度更新、文件版本上传、GitHub 活动及本周完成任务）。"
            "当前为统计摘要占位输出，已预留 AI 总结扩展接口（WeeklyProgressAISummarizer），"
            "后续接入大模型即可自动生成教学周报洞察。"
        )

        highlights: list[str] = []
        active_groups = sorted(
            [g for g in groups if int(g.get("weekly_upload_count") or 0) > 0],
            key=lambda g: (
                -int(g.get("weekly_upload_count") or 0),
                -(int(g.get("progress_percent") or 0)),
            ),
        )
        for grp in active_groups[:3]:
            highlights.append(
                f"队伍「{grp['group_name']}」本周上传/推进 {grp['weekly_upload_count']} 次，"
                f"任务完成 {grp['completed_tasks']}/{grp['total_tasks']}"
            )

        active_student_rows = sorted(
            [s for s in students if int(s.get("total_weekly_uploads") or 0) > 0],
            key=lambda s: -int(s.get("total_weekly_uploads") or 0),
        )
        for stu in active_student_rows[:3]:
            highlights.append(
                f"学生 {stu['name']} 本周共上传/推进 {stu['total_weekly_uploads']} 次"
                f"（进度 {stu['weekly_progress_events']} · 文件 {stu['weekly_file_versions']} · "
                f"GitHub {stu['weekly_github_events']} · 完成任务 {stu['weekly_completed_tasks']}）"
            )
        if not highlights:
            highlights.append("本周暂无新增学生上传记录，建议提醒各小组同步任务进度与文件版本。")

        attention_needed: list[str] = []
        for grp in groups:
            if grp.get("risk_level") == "high":
                attention_needed.append(
                    f"高风险队伍「{grp['group_name']}」存在逾期或低进度风险，建议优先跟进。"
                )

        zero_students = [s for s in students if int(s.get("total_weekly_uploads") or 0) == 0]
        for stu in zero_students[:6]:
            grp_label = stu.get("group_name") or "未分组"
            attention_needed.append(f"{stu['name']}（{grp_label}）近 7 天暂无上传或任务推进记录。")
        if len(zero_students) > 6:
            attention_needed.append(f"另有 {len(zero_students) - 6} 名学生本周暂无上传记录。")

        if not attention_needed:
            attention_needed.append("本周全班学生均有有效上传或推进记录，暂无异常预警。")

        return WeeklyAISummaryDTO(
            status="pending_ai_integration",
            provider=None,
            summary_text=summary_text,
            highlights=highlights,
            attention_needed=attention_needed,
        )


_weekly_ai_summarizer: WeeklyProgressAISummarizer = PlaceholderWeeklyAISummarizer()


def get_weekly_ai_summarizer() -> WeeklyProgressAISummarizer:
    """Return the active weekly progress AI summarizer hook."""
    return _weekly_ai_summarizer


def set_weekly_ai_summarizer(summarizer: WeeklyProgressAISummarizer | None) -> None:
    """Swap the weekly progress AI summarizer (pass None to restore the default placeholder)."""
    global _weekly_ai_summarizer
    _weekly_ai_summarizer = (
        summarizer if summarizer is not None else PlaceholderWeeklyAISummarizer()
    )


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _has_table(session: Session, table_name: str) -> bool:
    try:
        bind = session.get_bind()
        return bool(sa_inspect(bind).has_table(table_name))
    except Exception:
        return False


def _ensure_pdf_font() -> None:
    global _PDF_FONT_REGISTERED
    if not _PDF_FONT_REGISTERED:
        pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
        _PDF_FONT_REGISTERED = True


def _sanitize_xml(value: object) -> str:
    text = _XML_ILLEGAL_RE.sub("", str(value or ""))
    return xml_escape(text)


def _fmt_dt(value: datetime | None) -> str:
    if value is None:
        return "—"
    dt = _as_utc(value)
    assert dt is not None
    return dt.strftime("%Y-%m-%d %H:%M")


def _fmt_date(value: datetime | None) -> str:
    if value is None:
        return "—"
    dt = _as_utc(value)
    assert dt is not None
    return dt.strftime("%Y-%m-%d")


def build_weekly_progress_brief(
    session: Session,
    course: Course,
    *,
    group_progress_items: Sequence[Any] = (),
    risk_by_group: dict[UUID, str] | None = None,
    now: datetime | None = None,
) -> WeeklyProgressBriefDTO:
    """Aggregate past-7-day student uploads and group progress for a course."""
    period_end = _as_utc(now) or datetime.now(UTC)
    period_start = period_end - timedelta(days=7)
    generated_at = period_end

    students = list(
        session.scalars(
            select(User)
            .join(CourseMember, CourseMember.user_id == User.id)
            .where(
                CourseMember.course_id == course.id,
                CourseMember.role == "student",
                CourseMember.status == "active",
                CourseMember.left_at.is_(None),
            )
            .order_by(User.student_id.asc(), User.name.asc())
        ).all()
    )
    student_ids = {s.id for s in students}

    groups = list(
        session.scalars(
            select(ProjectGroup)
            .where(ProjectGroup.course_id == course.id)
            .order_by(ProjectGroup.created_at.asc(), ProjectGroup.name.asc())
        ).all()
    )
    group_names = {g.id: g.name for g in groups}

    projects = list(
        session.scalars(
            select(Project)
            .where(Project.course_id == course.id, Project.archived_at.is_(None))
            .order_by(Project.created_at.asc())
        ).all()
    )
    project_ids = [p.id for p in projects]
    project_to_group: dict[UUID, UUID] = {}
    proj_by_group: dict[UUID, Project] = {}
    for proj in projects:
        if proj.group_id is not None:
            project_to_group[proj.id] = proj.group_id
            if proj.group_id not in proj_by_group:
                proj_by_group[proj.group_id] = proj

    member_group_name: dict[UUID, str] = {}
    for uid, gid in session.execute(
        select(GroupMember.user_id, GroupMember.group_id)
        .join(ProjectGroup, ProjectGroup.id == GroupMember.group_id)
        .where(ProjectGroup.course_id == course.id, GroupMember.left_at.is_(None))
    ).all():
        member_group_name[uid] = group_names.get(gid, "")

    progress_counts: dict[UUID, int] = {}
    file_counts: dict[UUID, int] = {}
    github_counts: dict[UUID, int] = {}
    completed_task_counts: dict[UUID, int] = {}
    recent_by_student: dict[UUID, list[tuple[datetime, str]]] = {}
    group_weekly_uploads: dict[UUID, int] = {}

    def _record_student_event(uid: UUID, ts: datetime | None, label: str) -> None:
        if uid not in student_ids:
            return
        norm_ts = _as_utc(ts) or period_end
        recent_by_student.setdefault(uid, []).append((norm_ts, label))

    def _record_group_upload(project_id: UUID) -> None:
        gid = project_to_group.get(project_id)
        if gid is not None:
            group_weekly_uploads[gid] = group_weekly_uploads.get(gid, 0) + 1

    if project_ids:
        # 1. ProgressEvent in past 7 days
        for ev, task_title in session.execute(
            select(ProgressEvent, Task.title)
            .outerjoin(Task, Task.id == ProgressEvent.task_id)
            .where(
                ProgressEvent.project_id.in_(project_ids),
                ProgressEvent.created_at >= period_start,
            )
            .order_by(ProgressEvent.created_at.desc())
        ).all():
            ts = _as_utc(ev.created_at)
            if ts is not None and ts < period_start:
                continue
            _record_group_upload(ev.project_id)
            if ev.actor_id in student_ids:
                progress_counts[ev.actor_id] = progress_counts.get(ev.actor_id, 0) + 1
                pct = f" ({ev.progress_after}%)" if ev.progress_after is not None else ""
                tname = (task_title or "任务").strip()[:36]
                _record_student_event(ev.actor_id, ts, f"[进度] {tname}{pct}")

        # 2. FileVersion / LogicalFile in past 7 days
        if _has_table(session, "c_file_versions") and _has_table(session, "c_logical_files"):
            for fv, pid, logical_name in session.execute(
                select(FileVersion, LogicalFile.project_id, LogicalFile.name)
                .join(LogicalFile, LogicalFile.id == FileVersion.file_id)
                .where(
                    LogicalFile.project_id.in_(project_ids),
                    FileVersion.created_at >= period_start,
                )
                .order_by(FileVersion.created_at.desc())
            ).all():
                ts = _as_utc(fv.created_at)
                if ts is not None and ts < period_start:
                    continue
                _record_group_upload(pid)
                if fv.uploaded_by in student_ids:
                    file_counts[fv.uploaded_by] = file_counts.get(fv.uploaded_by, 0) + 1
                    fname = (fv.original_name or logical_name or "文件").strip()[:32]
                    _record_student_event(fv.uploaded_by, ts, f"[文件] {fname} v{fv.version_no}")

        # 3. GithubActivity in past 7 days
        if _has_table(session, "a_github_activities"):
            login_to_uid: dict[str, UUID] = {}
            for stu in students:
                if stu.github_username:
                    login_to_uid[stu.github_username.strip().lower()] = stu.id
            if student_ids and _has_table(session, "a_github_user_links"):
                for link in session.scalars(
                    select(GithubUserLink).where(GithubUserLink.user_id.in_(student_ids))
                ).all():
                    login_to_uid[link.login.strip().lower()] = link.user_id

            for act in session.scalars(
                select(GithubActivity)
                .where(
                    GithubActivity.project_id.in_(project_ids),
                    GithubActivity.deleted.is_(False),
                    GithubActivity.occurred_at >= period_start,
                )
                .order_by(GithubActivity.occurred_at.desc())
            ).all():
                ts = _as_utc(act.occurred_at)
                if ts is not None and ts < period_start:
                    continue
                _record_group_upload(act.project_id)
                uid = act.author_user_id
                if uid is None and act.author_login:
                    uid = login_to_uid.get(act.author_login.strip().lower())
                if uid in student_ids:
                    github_counts[uid] = github_counts.get(uid, 0) + 1
                    _record_student_event(uid, ts, f"[GitHub] {act.title[:36]}")

        # 4. Tasks completed in past 7 days
        completed_ts_expr = func.coalesce(Task.completed_at, Task.updated_at)
        for task in session.scalars(
            select(Task).where(
                Task.project_id.in_(project_ids),
                Task.status == "completed",
                completed_ts_expr >= period_start,
            )
        ).all():
            ts = _as_utc(task.completed_at or task.updated_at)
            if ts is not None and ts < period_start:
                continue
            _record_group_upload(task.project_id)

        for task, uid in session.execute(
            select(Task, TaskAssignee.user_id)
            .join(TaskAssignee, TaskAssignee.task_id == Task.id)
            .where(
                Task.project_id.in_(project_ids),
                Task.status == "completed",
                TaskAssignee.unassigned_at.is_(None),
                completed_ts_expr >= period_start,
            )
            .order_by(completed_ts_expr.desc())
        ).all():
            ts = _as_utc(task.completed_at or task.updated_at)
            if ts is not None and ts < period_start:
                continue
            if uid in student_ids:
                completed_task_counts[uid] = completed_task_counts.get(uid, 0) + 1
                _record_student_event(uid, ts, f"[完成任务] {task.title[:36]}")

    # Overall task snapshot fallback if group_progress_items wasn't supplied
    gp_map = {item.group_id: item for item in group_progress_items}
    snapshot_counts: dict[UUID, tuple[int, int]] = {}
    if not gp_map and project_ids:
        rows = session.execute(
            select(Task.project_id, Task.status, func.count(Task.id))
            .where(Task.project_id.in_(project_ids))
            .group_by(Task.project_id, Task.status)
        ).all()
        totals: dict[UUID, int] = {}
        dones: dict[UUID, int] = {}
        for pid, st, cnt in rows:
            totals[pid] = totals.get(pid, 0) + int(cnt)
            if st == "completed":
                dones[pid] = dones.get(pid, 0) + int(cnt)
        snapshot_counts = {pid: (dones.get(pid, 0), totals.get(pid, 0)) for pid in project_ids}

    risk_map = risk_by_group or {}
    group_dtos: list[WeeklyGroupProgressDTO] = []
    for g in groups:
        gp = gp_map.get(g.id)
        if gp is not None:
            project_name = gp.project_name
            progress_percent = gp.progress_percent
            done_t = int(gp.completed_tasks)
            total_t = int(gp.total_tasks)
        else:
            proj = proj_by_group.get(g.id)
            project_name = proj.name if proj is not None else None
            done_t, total_t = snapshot_counts.get(proj.id, (0, 0)) if proj is not None else (0, 0)
            progress_percent = round((done_t / total_t) * 100) if total_t > 0 else None

        group_dtos.append(
            WeeklyGroupProgressDTO(
                group_id=g.id,
                group_name=g.name,
                project_name=project_name,
                progress_percent=progress_percent,
                weekly_upload_count=group_weekly_uploads.get(g.id, 0),
                completed_tasks=done_t,
                total_tasks=total_t,
                risk_level=risk_map.get(g.id),
            )
        )

    student_dtos: list[WeeklyStudentUploadDTO] = []
    for stu in students:
        pe_cnt = progress_counts.get(stu.id, 0)
        fv_cnt = file_counts.get(stu.id, 0)
        gh_cnt = github_counts.get(stu.id, 0)
        ct_cnt = completed_task_counts.get(stu.id, 0)
        total_up = pe_cnt + fv_cnt + gh_cnt + ct_cnt
        events = sorted(recent_by_student.get(stu.id, []), key=lambda item: item[0], reverse=True)
        latest_at = events[0][0] if events else None
        student_dtos.append(
            WeeklyStudentUploadDTO(
                user_id=stu.id,
                name=(stu.name or stu.email or stu.username or str(stu.id)).strip(),
                student_number=stu.student_id,
                group_name=member_group_name.get(stu.id) or None,
                weekly_progress_events=pe_cnt,
                weekly_file_versions=fv_cnt,
                weekly_github_events=gh_cnt,
                weekly_completed_tasks=ct_cnt,
                total_weekly_uploads=total_up,
                latest_upload_at=latest_at,
                recent_items=[label for _, label in events[:4]],
            )
        )

    student_dtos.sort(
        key=lambda s: (
            -s.total_weekly_uploads,
            -(s.latest_upload_at.timestamp() if s.latest_upload_at else 0.0),
            s.name,
        )
    )

    total_weekly_uploads = sum(s.total_weekly_uploads for s in student_dtos)
    active_students_this_week = sum(1 for s in student_dtos if s.total_weekly_uploads > 0)

    brief_payload: dict[str, Any] = {
        "course_id": str(course.id),
        "course_name": course.name,
        "period_start": period_start.isoformat(),
        "period_end": period_end.isoformat(),
        "total_students": len(student_dtos),
        "active_students_this_week": active_students_this_week,
        "total_weekly_uploads": total_weekly_uploads,
        "groups": [g.model_dump(mode="json") for g in group_dtos],
        "students": [s.model_dump(mode="json") for s in student_dtos],
    }
    ai_summary = get_weekly_ai_summarizer().summarize(brief_payload)

    return WeeklyProgressBriefDTO(
        course_id=course.id,
        course_name=course.name,
        period_start=period_start,
        period_end=period_end,
        generated_at=generated_at,
        total_students=len(student_dtos),
        active_students_this_week=active_students_this_week,
        total_weekly_uploads=total_weekly_uploads,
        groups=group_dtos,
        students=student_dtos,
        ai_summary=ai_summary,
    )


def render_weekly_progress_pdf(brief: WeeklyProgressBriefDTO) -> bytes:
    """Render a WeeklyProgressBriefDTO into A4 PDF bytes using ReportLab + STSong-Light."""
    _ensure_pdf_font()
    stream = BytesIO()
    page_w, _ = A4
    margin = 38.0
    usable_w = page_w - margin * 2

    doc = SimpleDocTemplate(
        stream,
        pagesize=A4,
        leftMargin=margin,
        rightMargin=margin,
        topMargin=40.0,
        bottomMargin=40.0,
        title=f"{brief.course_name} - 学生每周上传进度报告",
    )

    st_eyebrow = ParagraphStyle(
        "GPWeeklyEyebrow",
        fontName="STSong-Light",
        fontSize=8.5,
        leading=12,
        textColor=colors.HexColor("#64748B"),
        spaceAfter=3,
        wordWrap="CJK",
    )
    st_title = ParagraphStyle(
        "GPWeeklyTitle",
        fontName="STSong-Light",
        fontSize=16,
        leading=22,
        textColor=colors.HexColor("#0F172A"),
        spaceAfter=5,
        wordWrap="CJK",
    )
    st_subtitle = ParagraphStyle(
        "GPWeeklySubtitle",
        fontName="STSong-Light",
        fontSize=9,
        leading=13,
        textColor=colors.HexColor("#475569"),
        spaceAfter=8,
        wordWrap="CJK",
    )
    st_h1 = ParagraphStyle(
        "GPWeeklyH1",
        fontName="STSong-Light",
        fontSize=12,
        leading=17,
        textColor=colors.HexColor("#0F172A"),
        spaceBefore=10,
        spaceAfter=5,
        wordWrap="CJK",
    )
    st_body = ParagraphStyle(
        "GPWeeklyBody",
        fontName="STSong-Light",
        fontSize=9.2,
        leading=14.5,
        textColor=colors.HexColor("#334155"),
        spaceAfter=4,
        wordWrap="CJK",
    )
    st_cell = ParagraphStyle(
        "GPWeeklyCell",
        fontName="STSong-Light",
        fontSize=8.0,
        leading=11.5,
        textColor=colors.HexColor("#1E293B"),
        wordWrap="CJK",
    )
    st_cell_head = ParagraphStyle(
        "GPWeeklyCellHead",
        fontName="STSong-Light",
        fontSize=8.2,
        leading=11.5,
        textColor=colors.HexColor("#0F172A"),
        wordWrap="CJK",
    )
    st_footer = ParagraphStyle(
        "GPWeeklyFooter",
        fontName="STSong-Light",
        fontSize=8.0,
        leading=12,
        alignment=TA_CENTER,
        textColor=colors.HexColor("#94A3B8"),
        spaceBefore=12,
        wordWrap="CJK",
    )

    story: list[Any] = [
        Paragraph("GroupProof 教学周报 · 学生上传进度汇总", st_eyebrow),
        Paragraph(f"<b>{_sanitize_xml(brief.course_name)}</b>", st_title),
        Paragraph(
            _sanitize_xml(
                f"统计周期：{_fmt_date(brief.period_start)} 至 {_fmt_date(brief.period_end)}（近 7 天）"
                f"  ·  生成时间：{_fmt_dt(brief.generated_at)} UTC"
            ),
            st_subtitle,
        ),
        HRFlowable(width="100%", thickness=0.8, color=colors.HexColor("#CBD5E1"), spaceAfter=10),
    ]

    # 1. KPI Overview
    kpi_table = Table(
        [
            [
                Paragraph("<b>在册学生数</b>", st_cell_head),
                Paragraph("<b>本周活跃学生</b>", st_cell_head),
                Paragraph("<b>本周上传/推进总数</b>", st_cell_head),
                Paragraph("<b>关联队伍数</b>", st_cell_head),
            ],
            [
                Paragraph(f"{brief.total_students} 人", st_cell),
                Paragraph(f"{brief.active_students_this_week} 人", st_cell),
                Paragraph(f"{brief.total_weekly_uploads} 次", st_cell),
                Paragraph(f"{len(brief.groups)} 支", st_cell),
            ],
        ],
        colWidths=[usable_w / 4] * 4,
    )
    kpi_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#F8FAFC")),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CBD5E1")),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    story.extend([kpi_table, Spacer(1, 10)])

    # 2. AI Summary Panel
    story.append(Paragraph("<b>本周汇报摘要（AI 总结接口已预留）</b>", st_h1))
    ai = brief.ai_summary
    status_label = (
        f"AI 已生成（{ai.provider or 'default'}）"
        if ai.status == "generated"
        else "待接入 AI 总结服务（当前为规则摘要占位）"
    )
    ai_blocks: list[Any] = [
        Paragraph(f"<b>接口状态：</b>{_sanitize_xml(status_label)}", st_body),
        Paragraph(_sanitize_xml(ai.summary_text), st_body),
    ]
    if ai.highlights:
        ai_blocks.append(Paragraph("<b>本周亮点：</b>", st_body))
        for item in ai.highlights:
            ai_blocks.append(Paragraph(f"• {_sanitize_xml(item)}", st_body))
    if ai.attention_needed:
        ai_blocks.append(Paragraph("<b>重点关注：</b>", st_body))
        for item in ai.attention_needed:
            ai_blocks.append(Paragraph(f"• {_sanitize_xml(item)}", st_body))

    ai_panel = Table([[ai_blocks]], colWidths=[usable_w])
    ai_panel.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#F8FAFC")),
                ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#94A3B8")),
                ("TOPPADDING", (0, 0), (-1, -1), 8),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
                ("LEFTPADDING", (0, 0), (-1, -1), 10),
                ("RIGHTPADDING", (0, 0), (-1, -1), 10),
            ]
        )
    )
    story.extend([ai_panel, Spacer(1, 10)])

    # 3. Group Weekly Progress Table
    story.append(Paragraph("<b>各队伍本周进度概览</b>", st_h1))
    risk_labels = {"high": "高风险", "medium": "中风险"}
    group_rows: list[list[Paragraph]] = [
        [
            Paragraph("<b>队伍名称</b>", st_cell_head),
            Paragraph("<b>关联项目</b>", st_cell_head),
            Paragraph("<b>整体进度</b>", st_cell_head),
            Paragraph("<b>任务完成</b>", st_cell_head),
            Paragraph("<b>本周上传</b>", st_cell_head),
            Paragraph("<b>风险状态</b>", st_cell_head),
        ]
    ]
    if brief.groups:
        for grp in brief.groups:
            pct_str = f"{grp.progress_percent}%" if grp.progress_percent is not None else "—"
            risk_str = risk_labels.get(grp.risk_level or "", "正常")
            group_rows.append(
                [
                    Paragraph(_sanitize_xml(grp.group_name), st_cell),
                    Paragraph(_sanitize_xml(grp.project_name or "未立项"), st_cell),
                    Paragraph(pct_str, st_cell),
                    Paragraph(f"{grp.completed_tasks}/{grp.total_tasks}", st_cell),
                    Paragraph(f"{grp.weekly_upload_count}", st_cell),
                    Paragraph(_sanitize_xml(risk_str), st_cell),
                ]
            )
    else:
        group_rows.append([Paragraph("暂无小组数据", st_cell)] + [Paragraph("—", st_cell)] * 5)

    g_widths = [usable_w * r for r in (0.20, 0.28, 0.12, 0.14, 0.13, 0.13)]
    g_table = Table(group_rows, colWidths=g_widths, repeatRows=1)
    g_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#EFF6FF")),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F8FAFC")]),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CBD5E1")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.extend([g_table, Spacer(1, 10)])

    # 4. Student Weekly Upload Details Table
    story.append(Paragraph("<b>学生本周上传进度明细</b>", st_h1))
    stu_rows: list[list[Paragraph]] = [
        [
            Paragraph("<b>姓名</b>", st_cell_head),
            Paragraph("<b>学号</b>", st_cell_head),
            Paragraph("<b>所属队伍</b>", st_cell_head),
            Paragraph("<b>进度</b>", st_cell_head),
            Paragraph("<b>文件</b>", st_cell_head),
            Paragraph("<b>GH</b>", st_cell_head),
            Paragraph("<b>任务</b>", st_cell_head),
            Paragraph("<b>合计</b>", st_cell_head),
            Paragraph("<b>最近上传与动态</b>", st_cell_head),
        ]
    ]
    if brief.students:
        for stu in brief.students:
            latest = _fmt_dt(stu.latest_upload_at)
            recent_txt = "；".join(stu.recent_items[:2]) if stu.recent_items else "本周暂无记录"
            detail_txt = f"{latest}\n{recent_txt}" if stu.latest_upload_at else recent_txt
            stu_rows.append(
                [
                    Paragraph(_sanitize_xml(stu.name), st_cell),
                    Paragraph(_sanitize_xml(stu.student_number or "—"), st_cell),
                    Paragraph(_sanitize_xml(stu.group_name or "未分组"), st_cell),
                    Paragraph(f"{stu.weekly_progress_events}", st_cell),
                    Paragraph(f"{stu.weekly_file_versions}", st_cell),
                    Paragraph(f"{stu.weekly_github_events}", st_cell),
                    Paragraph(f"{stu.weekly_completed_tasks}", st_cell),
                    Paragraph(f"<b>{stu.total_weekly_uploads}</b>", st_cell),
                    Paragraph(_sanitize_xml(detail_txt).replace("\n", "<br/>"), st_cell),
                ]
            )
    else:
        stu_rows.append([Paragraph("暂无在册学生", st_cell)] + [Paragraph("—", st_cell)] * 8)

    s_widths = [usable_w * r for r in (0.12, 0.11, 0.12, 0.06, 0.06, 0.06, 0.06, 0.07, 0.34)]
    s_table = Table(stu_rows, colWidths=s_widths, repeatRows=1)
    s_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#EFF6FF")),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F8FAFC")]),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CBD5E1")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.append(s_table)
    story.append(Paragraph("GroupProof 教学数据报告中心 · 本周学生上传进度自动生成", st_footer))

    doc.build(story)
    return stream.getvalue()
