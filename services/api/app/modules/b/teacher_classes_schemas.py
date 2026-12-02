"""Schemas for teacher class creation, student roster, team plaza, and group progress."""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, Field, model_validator

from app.modules.b.milestones_schemas import MilestoneDTO

JoinMode = Literal["direct", "approval"]
ClassTab = Literal["active", "ended", "all"]
RosterFilter = Literal["all", "grouped", "ungrouped"]
ProgressState = Literal["no_project", "no_milestones", "tracking"]
RiskLevel = Literal["low", "medium", "high"]


class WhitelistEntryInput(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    student_number: str | None = Field(default=None, max_length=64)
    email: str | None = Field(default=None, max_length=255)

    @model_validator(mode="after")
    def normalize_and_validate(self) -> Self:
        self.name = (self.name or "").strip() or None
        self.student_number = (self.student_number or "").strip() or None
        self.email = (self.email or "").strip().lower() or None
        if not self.student_number and not self.email:
            raise ValueError("student_number or email is required")
        return self


class WhitelistEntryDTO(BaseModel):
    id: UUID
    course_id: UUID
    name: str | None
    student_number: str | None
    email: str | None
    user_id: UUID | None
    joined: bool
    created_at: datetime


class WhitelistResponseDTO(BaseModel):
    whitelist_enabled: bool
    items: list[WhitelistEntryDTO]


class WhitelistImportRequest(BaseModel):
    entries: list[WhitelistEntryInput] = Field(max_length=500)
    enable_whitelist: bool | None = None


class WhitelistImportResultDTO(BaseModel):
    added: int
    skipped: int
    total: int
    whitelist_enabled: bool
    items: list[WhitelistEntryDTO]


class WhitelistSettingsRequest(BaseModel):
    whitelist_enabled: bool


class DeleteWhitelistEntryResultDTO(BaseModel):
    deleted: bool = True
    entry_id: str


class CreateClass(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    semester: str = Field(min_length=1, max_length=64)
    college: str = Field(min_length=1, max_length=160)
    code: str | None = Field(default=None, max_length=64, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$")
    project_deadline: AwareDatetime
    formation_deadline: AwareDatetime | None = None
    min_group_size: int = Field(default=1, ge=1, le=50)
    max_group_size: int = Field(default=6, ge=1, le=50)
    join_mode: JoinMode = "direct"
    whitelist_enabled: bool = False
    whitelist_entries: list[WhitelistEntryInput] = Field(default_factory=list, max_length=500)

    @model_validator(mode="after")
    def validate_bounds(self) -> Self:
        if self.min_group_size > self.max_group_size:
            raise ValueError("min_group_size must not exceed max_group_size")
        if self.formation_deadline and self.formation_deadline > self.project_deadline:
            raise ValueError("formation_deadline must not follow project_deadline")
        return self


class RotateInvite(BaseModel):
    expected_version: int = Field(ge=0)


class RemoveStudent(BaseModel):
    reason: str = Field(min_length=1, max_length=500)


class TeacherCreateGroup(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    direction: str | None = Field(default=None, max_length=200)


class Assign(BaseModel):
    student_id: UUID
    to_group_id: UUID | None = None
    from_group_version: int | None = None
    to_group_version: int | None = None
    reason: str | None = Field(default=None, max_length=500)


class SetLeader(BaseModel):
    user_id: UUID
    expected_version: int = Field(ge=0)


class GroupRefDTO(BaseModel):
    id: UUID
    name: str


class ProjectRefDTO(BaseModel):
    id: UUID
    name: str
    href: str
    planned_task_count: int = 0
    code_discovered_task_count: int = 0
    code_discovered_weight_share: float = 0.0
    high_expansion_warning: bool = False


class TeacherClassSummaryDTO(BaseModel):
    id: UUID
    code: str
    name: str
    semester: str
    college: str
    status: str
    student_count: int
    group_count: int
    ungrouped_count: int
    pending_join_count: int
    href: str


class TeacherClassPageDTO(BaseModel):
    items: list[TeacherClassSummaryDTO]
    counts: dict[str, int]


class ClassDetailDTO(TeacherClassSummaryDTO):
    invite_code: str | None
    join_url: str | None
    join_mode: JoinMode
    project_deadline: datetime | None
    formation_deadline: datetime | None
    min_group_size: int
    max_group_size: int
    lock_version: int
    can_manage: bool
    whitelist_enabled: bool = False
    whitelist_count: int = 0


class RosterStudentDTO(BaseModel):
    id: UUID
    name: str | None
    student_number: str | None
    email: str | None
    initial: str
    joined_at: datetime
    status: Literal["grouped", "ungrouped", "left"]
    group: GroupRefDTO | None
    is_leader: bool
    in_project_group: bool


class RosterDTO(BaseModel):
    items: list[RosterStudentDTO]
    counts: dict[str, int]
    pending_join_count: int
    whitelist_enabled: bool = False
    whitelist: list[WhitelistEntryDTO] = Field(default_factory=list)


class MilestoneRefDTO(BaseModel):
    id: UUID
    title: str
    deadline: datetime | None
    href: str


class GroupProgressDTO(BaseModel):
    state: ProgressState
    milestones_total: int
    milestones_completed: int
    overall_percent: int | None
    next_milestone: MilestoneRefDTO | None
    overdue_count: int
    risk_level: RiskLevel | None


class PlazaMemberDTO(BaseModel):
    id: UUID
    name: str | None
    student_number: str | None
    initial: str
    is_leader: bool


class PlazaGroupDTO(BaseModel):
    id: UUID
    name: str
    direction: str | None
    leader_id: UUID | None
    members: list[PlazaMemberDTO]
    member_count: int
    max_group_size: int
    roster_frozen: bool
    has_project: bool
    project: ProjectRefDTO | None
    lock_version: int
    accepts_drop: bool
    locked_reason: str | None
    members_locked: bool
    progress: GroupProgressDTO
    href: str


class PlazaDTO(BaseModel):
    course_id: UUID
    groups: list[PlazaGroupDTO]
    ungrouped: list[PlazaMemberDTO]
    formation_deadline: datetime | None
    formation_open: bool
    can_manage: bool


class AssignResultDTO(BaseModel):
    student_id: UUID
    from_group: PlazaGroupDTO | None
    to_group: PlazaGroupDTO | None


class TeacherGroupMemberDTO(BaseModel):
    id: UUID
    name: str | None
    student_number: str | None
    email: str | None
    role: Literal["leader", "member"]
    joined_at: datetime
    open_task_count: int


class TaskStatusCountsDTO(BaseModel):
    completed: int = 0
    pending_verification: int = 0
    in_progress: int = 0
    pending_submission: int = 0
    not_started: int = 0
    total: int = 0


class CodeSummaryDTO(BaseModel):
    total_commits: int = 0
    total_prs: int = 0
    merged_prs: int = 0
    total_additions: int = 0
    total_deletions: int = 0
    net_lines: int = 0
    ci_runs: int = 0
    ci_passed: int = 0


class FeishuSummaryDTO(BaseModel):
    linked_chats_count: int = 0
    total_insights: int = 0
    category_counts: dict[str, int] = Field(default_factory=dict)


class TeacherMemberAnalyticsDTO(BaseModel):
    user_id: UUID
    name: str
    role: Literal["leader", "member"]
    formal_share: float = 0.0
    task_credit: float = 0.0
    assigned_tasks: int = 0
    completed_tasks: int = 0
    formal_evidence_count: int = 0
    commits: int = 0
    pull_requests: int = 0
    additions: int = 0
    deletions: int = 0
    net_lines: int = 0
    feishu_insight_mentions: int = 0
    activity_share: float = 0.0


class TeacherGroupAnalyticsDTO(BaseModel):
    task_status_counts: TaskStatusCountsDTO
    code_summary: CodeSummaryDTO
    feishu_summary: FeishuSummaryDTO
    contribution_status: Literal["none", "draft", "frozen"] = "none"
    contribution_version: int | None = None
    members: list[TeacherMemberAnalyticsDTO] = Field(default_factory=list)


class TeacherReportSectionDTO(BaseModel):
    key: str
    title: str
    content: str


class TeacherReportReviewDTO(BaseModel):
    action: str
    reason: str
    actor_name: str | None = None
    created_at: datetime | None = None


class TeacherGroupReportPreviewDTO(BaseModel):
    report_id: UUID
    project_id: UUID
    status: str
    version: int | None = None
    locale: str = "zh-Hans"
    submitted_at: datetime | None = None
    finalized_at: datetime | None = None
    updated_at: datetime | None = None
    chapter_order: list[str] = Field(default_factory=list)
    sections: list[TeacherReportSectionDTO] = Field(default_factory=list)
    markdown_download_url: str | None = None
    export_request_url: str | None = None
    reviews: list[TeacherReportReviewDTO] = Field(default_factory=list)


class TeacherGroupDetailDTO(BaseModel):
    group: PlazaGroupDTO
    members: list[TeacherGroupMemberDTO]
    milestones: list[MilestoneDTO]
    member_changes_href: str
    analytics: TeacherGroupAnalyticsDTO | None = None
    report_preview: TeacherGroupReportPreviewDTO | None = None


class GroupImportRequest(BaseModel):
    raw_text: str = Field(min_length=1, max_length=200_000)
    locale: str | None = Field(default=None, max_length=16)

    @model_validator(mode="before")
    @classmethod
    def accept_text_alias(cls, data: object) -> object:
        if isinstance(data, dict) and "raw_text" not in data and "text" in data:
            return {**data, "raw_text": data["text"]}
        return data


class ImportedGroupSummaryDTO(BaseModel):
    id: UUID
    name: str
    member_count: int
    leader_id: UUID | None = None


class ImportedStudentAssignmentDTO(BaseModel):
    student_id: UUID
    student_name: str | None = None
    student_number: str | None = None
    group_id: UUID
    group_name: str
    is_leader: bool = False


class GroupImportSkipDTO(BaseModel):
    line: int
    group_name: str
    identifier: str
    reason: Literal["already_in_group", "already_in_other_group", "duplicate_in_input"]


class GroupImportErrorDTO(BaseModel):
    line: int
    group_name: str
    identifier: str
    code: str
    message: str


class GroupImportSummaryDTO(BaseModel):
    created_groups_count: int = 0
    assigned_students_count: int = 0
    skipped_count: int = 0
    errors_count: int = 0


class GroupImportResultDTO(BaseModel):
    created_groups: list[ImportedGroupSummaryDTO] = Field(default_factory=list)
    assigned_students: list[ImportedStudentAssignmentDTO] = Field(default_factory=list)
    skipped: list[GroupImportSkipDTO] = Field(default_factory=list)
    errors: list[GroupImportErrorDTO] = Field(default_factory=list)
    summary: GroupImportSummaryDTO


NotificationTargetScope = Literal["all", "group", "ungrouped"]


class SendClassNotificationRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=2000)
    target_scope: NotificationTargetScope = "all"
    group_id: UUID | None = None
    locale: str | None = Field(default=None, max_length=16)

    @model_validator(mode="after")
    def validate_scope(self) -> Self:
        self.title = self.title.strip()
        self.body = self.body.strip()
        if not self.title or not self.body:
            raise ValueError("title and body must not be blank")
        if self.target_scope == "group" and self.group_id is None:
            raise ValueError("group_id is required when target_scope is 'group'")
        return self


class SendClassNotificationResultDTO(BaseModel):
    batch_id: UUID
    course_id: UUID
    title: str
    body: str
    target_scope: NotificationTargetScope
    group_id: UUID | None = None
    group_name: str | None = None
    sent_count: int
    recipients_count: int
    created_at: datetime


class SentClassNotificationItemDTO(BaseModel):
    batch_id: UUID
    title: str
    body: str
    target_scope: NotificationTargetScope
    group_id: UUID | None = None
    group_name: str | None = None
    sent_count: int
    recipients_count: int
    sender_id: UUID | None = None
    sender_name: str | None = None
    created_at: datetime


class SentClassNotificationsDTO(BaseModel):
    course_id: UUID
    can_send: bool
    items: list[SentClassNotificationItemDTO] = Field(default_factory=list)


class ClassSettingsDTO(ClassDetailDTO):
    description: str | None = None
    archived_at: datetime | None = None
    can_delete: bool
    is_owner: bool


class UpdateSettings(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    semester: str | None = Field(default=None, min_length=1, max_length=64)
    college: str | None = Field(default=None, min_length=1, max_length=160)
    description: str | None = Field(default=None, max_length=2000)
    formation_deadline: AwareDatetime | None = None
    project_deadline: AwareDatetime | None = None
    min_group_size: int | None = Field(default=None, ge=1, le=50)
    max_group_size: int | None = Field(default=None, ge=1, le=50)
    join_mode: JoinMode | None = None
    expected_version: int = Field(ge=0)


class EndClass(BaseModel):
    reason: str = Field(min_length=1, max_length=500)
    expected_version: int = Field(ge=0)


class ArchiveClass(BaseModel):
    expected_version: int = Field(ge=0)


class ReopenClass(BaseModel):
    reason: str = Field(min_length=1, max_length=500)
    expected_version: int = Field(ge=0)


class DeleteClassResultDTO(BaseModel):
    deleted: bool = True
    course_id: UUID


class DeleteGroupResultDTO(BaseModel):
    deleted: bool = True
    course_id: UUID
    group_id: UUID
