# ruff: noqa: E501
"""A5 GitHub 活动：同步提交 / 合并请求 / CI 运行，识别作者，给 C 的活动页和证据页读取。

规则：
- 只读：只调用 GitHub 的读取接口；每次同步读默认分支最近 100 条提交、100 个合并请求、100 次 CI 运行；
- 作者识别：按 GitHub 返回的账号 ID 和成员通过授权关联的账号 ID 匹配，保留未匹配记录的来源名称；
- 来源被删除：窗口内本该出现却没出现的提交/CI 运行，逐个向 GitHub 确认，GitHub 明确说查不到才标记
  deleted；网络或权限失败整体 503，绝不当作删除；
- 同步到新提交后，调用 C 的任务号匹配函数（commit 里写 ``#T-012`` 自动关联任务）。
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import String, cast, func, select
from sqlalchemy.orm import Session

from app.api.errors import ApiError
from app.auth.models import PasswordCredential, SchoolEmailBinding, VerifiedGithubIdentity
from app.db.models import ProjectMember, User
from app.modules.a import permissions
from app.modules.a.models import GithubActivity, GithubRepoLink, GithubUserLink
from app.modules.c.activity_ports import (
    ActivitySourcePage,
    ActivitySourceQuery,
    ActivitySourceRecord,
)
from app.modules.c.source_ports import VerifiedSource

logger = logging.getLogger("groupproof.a.github_activity")

KINDS = ("commit", "pull_request", "ci_run")
MAX_VERIFY_PER_SYNC = 30
MAX_NON_DEFAULT_BRANCH_COMMITS = 100
MAX_COMMIT_DETAIL_PER_SYNC = 80
MAX_COMMIT_FILES = 80
MAX_PATCH_CHARS = 6000
MAX_TOTAL_PATCH_CHARS = 120_000
_LOGIN = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})")
_ACTOR_ACCOUNT_ID = "_github_actor_account_id"
_SECRET = re.compile(
    r"(?i)(api[_-]?key|token|secret|password|private[_-]?key)(\s*[=:]\s*)([^\s,;]+)"
)


def _parse_time(value: str | None) -> datetime:
    if not value:
        return datetime.now(UTC)
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


_COMMIT_MUTABLE_DETAIL_KEYS = frozenset(
    {
        "branch",
        "branches",
        "files_fetched",
        "files",
        "files_truncated",
        "additions",
        "deletions",
        "total",
        "changed_files",
    }
)


def _source_detail(detail: dict[str, Any] | None) -> dict[str, Any]:
    return {key: value for key, value in (detail or {}).items() if key != _ACTOR_ACCOUNT_ID}


def _source_revision(values: dict[str, Any], *, kind: str | None = None) -> str:
    # Membership and OAuth bindings can change independently of the GitHub source.
    # For immutable commits, branch membership and lazy diff hydration are derived
    # metadata and must not alter the commit's canonical revision hash.
    payload = {key: value for key, value in values.items() if key != "author_user_id"}
    detail = _source_detail(values["detail"])
    if kind == "commit":
        detail = {k: v for k, v in detail.items() if k not in _COMMIT_MUTABLE_DETAIL_KEYS}
    payload["detail"] = detail
    occurred_at = values["occurred_at"]
    if occurred_at.tzinfo is None:
        occurred_at = occurred_at.replace(tzinfo=UTC)
    payload["occurred_at"] = occurred_at.astimezone(UTC).isoformat()
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str).encode()
    ).hexdigest()


def _safe_url(value: Any) -> str | None:
    if isinstance(value, str) and value.startswith("https://github.com/") and len(value) <= 500:
        return value
    return None


def _line(text: str | None, limit: int = 240) -> str:
    first = (text or "").strip().splitlines()[0] if (text or "").strip() else ""
    return first[:limit]


def _redact_patch(value: Any) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    text = value[:MAX_PATCH_CHARS]
    return _SECRET.sub(r"\1\2[REDACTED]", text)


def _commit_detail(detail: dict[str, Any]) -> tuple[list[dict[str, Any]], bool, dict[str, int]]:
    """保留可供摘要引用的文件级变更，限制大小并做常见凭据脱敏。"""
    raw_files = detail.get("files")
    if not isinstance(raw_files, list):
        return [], bool(detail.get("files_truncated")), {}
    files: list[dict[str, Any]] = []
    total_patch = 0
    truncated = bool(detail.get("files_truncated"))
    for raw in raw_files:
        if not isinstance(raw, dict) or not isinstance(raw.get("filename"), str):
            continue
        path = raw["filename"].strip()
        if not path:
            continue
        raw_status = raw.get("status")
        status = (
            raw_status
            if isinstance(raw_status, str)
            and raw_status
            in {
                "added",
                "modified",
                "deleted",
                "renamed",
            }
            else "unknown"
        )
        additions = raw.get("additions") if type(raw.get("additions")) is int else 0
        deletions = raw.get("deletions") if type(raw.get("deletions")) is int else 0
        patch = _redact_patch(raw.get("patch"))
        if patch is not None:
            if total_patch + len(patch) > MAX_TOTAL_PATCH_CHARS:
                truncated = True
                patch = None
            else:
                total_patch += len(patch)
        if len(files) >= MAX_COMMIT_FILES:
            truncated = True
            break
        files.append(
            {
                "path": path[:500],
                "status": status,
                "additions": max(0, min(additions, 1_000_000)),
                "deletions": max(0, min(deletions, 1_000_000)),
                "patch": patch,
            }
        )
    stats = detail.get("stats") if isinstance(detail.get("stats"), dict) else {}
    totals = {
        key: max(0, min(stats.get(key, 0), 1_000_000))
        for key in ("additions", "deletions", "total")
        if type(stats.get(key)) is int
    }
    if type(detail.get("changed_files")) is int:
        totals["changed_files"] = max(0, min(detail["changed_files"], 1_000_000))
    return files, truncated, totals


# ---------------------------------------------------------------- 作者识别


def _github_account_id(actor: dict[str, Any]) -> int | None:
    value = actor.get("id")
    if type(value) is int and 0 < value <= 2**63 - 1:
        return value
    return None


def _verified_member_identities(project_id):
    return (
        select(VerifiedGithubIdentity)
        .join(ProjectMember, ProjectMember.user_id == VerifiedGithubIdentity.user_id)
        .join(User, User.id == VerifiedGithubIdentity.user_id)
        .where(
            ProjectMember.project_id == project_id,
            ProjectMember.left_at.is_(None),
            User.status == "active",
        )
    )


class AuthorResolver:
    """同步时按 GitHub 账号 ID 查找本项目的活跃成员。"""

    def __init__(self, session: Session, project_id: UUID) -> None:
        identities = session.scalars(_verified_member_identities(project_id))
        self.by_account_id = {identity.github_user_id: identity.user_id for identity in identities}

    def resolve(self, account_id: int | None) -> UUID | None:
        return self.by_account_id.get(account_id) if account_id is not None else None


def _verified_author_id():
    # Rows from before OAuth have no marker. Recheck the current binding and
    # membership even when the activity has yet to be synced again.
    return (
        _verified_member_identities(GithubActivity.project_id)
        .with_only_columns(VerifiedGithubIdentity.user_id)
        .where(
            cast(VerifiedGithubIdentity.github_user_id, String)
            == GithubActivity.detail[_ACTOR_ACCOUNT_ID].as_string(),
        )
        .correlate(GithubActivity)
        .scalar_subquery()
    )


def set_github_login(session: Session, user: User, login: str | None) -> GithubUserLink | None:
    """维护旧版客户端自行声明的 GitHub 用户名。"""
    permissions.require_active(user)
    existing = session.get(GithubUserLink, user.id)
    if login is None or not login.strip():
        if existing is not None:
            session.delete(existing)
            session.flush()
        return None
    value = login.strip().lstrip("@")
    if not _LOGIN.fullmatch(value):
        raise ApiError(422, "INVALID_GITHUB_LOGIN", "GitHub 用户名格式不正确。")
    owner = session.scalar(
        select(GithubUserLink).where(func.lower(GithubUserLink.login) == value.lower())
    )
    if owner is not None and owner.user_id != user.id:
        raise ApiError(409, "GITHUB_LOGIN_TAKEN", "这个 GitHub 用户名已经被其他账号使用。")
    if existing is None:
        existing = GithubUserLink(user_id=user.id, login=value.lower())
        session.add(existing)
    else:
        existing.login = value.lower()
    session.flush()
    return existing


# ---------------------------------------------------------------- 同步


def _upsert(
    session: Session,
    link: GithubRepoLink,
    existing: dict[tuple[str, str], GithubActivity],
    totals: dict[str, int],
    now: datetime,
    *,
    kind: str,
    external_id: str,
    account_id: int | None,
    values: dict[str, Any],
    new_commits: list[GithubActivity],
) -> None:
    if account_id is not None:
        # Keep the marker out of public source snapshots and revision hashes.
        values["detail"][_ACTOR_ACCOUNT_ID] = str(account_id)
    revision = _source_revision(values, kind=kind)
    row = existing.get((kind, external_id))
    if row is None:
        row = GithubActivity(
            id=uuid4(),
            project_id=link.project_id,
            link_id=link.id,
            kind=kind,
            external_id=external_id,
            revision=revision,
            synced_at=now,
            deleted=False,
            **values,
        )
        session.add(row)
        existing[(kind, external_id)] = row
        totals[{"commit": "commits", "pull_request": "pulls", "ci_run": "ci_runs"}[kind]] += 1
        if kind == "commit":
            new_commits.append(row)
        return
    if not row.deleted:
        same_source = (
            row.revision == revision
            or _source_revision({key: getattr(row, key) for key in values}, kind=kind) == revision
        )
        if same_source:
            if (
                row.author_user_id != values["author_user_id"]
                or row.detail != values["detail"]
                or row.revision != revision
            ):
                row.author_user_id = values["author_user_id"]
                row.detail = values["detail"]
                row.revision = revision
                row.synced_at = now
            return
    for key, value in values.items():
        setattr(row, key, value)
    row.revision, row.synced_at, row.deleted = revision, now, False


def _discover_branches(client, owner: str, repo: str, default_branch: str, inst: int) -> list[str]:
    """发现要同步提交的全部分支：默认分支优先，其次 develop 等常用分支，覆盖仓库全部分支。"""
    ordered: list[str] = [default_branch]
    reader = getattr(client, "branches", None)
    if not callable(reader):
        return ordered
    try:
        raw_branches = reader(owner, repo, inst)
    except (ApiError, TypeError, ValueError) as exc:
        logger.info("branch listing unavailable for %s/%s: %s", owner, repo, exc)
        return ordered
    names = [
        item["name"].strip()
        for item in raw_branches
        if isinstance(item, dict) and isinstance(item.get("name"), str) and item["name"].strip()
    ]
    priority = {"develop": 0, "dev": 1, "staging": 2, "main": 3, "master": 4}
    extras = sorted(
        (name for name in dict.fromkeys(names) if name != default_branch),
        key=lambda name: (priority.get(name.lower(), 10), name.lower()),
    )
    return ordered + extras


def _fetch_branch_commits(
    client, owner: str, repo: str, branch: str, inst: int, *, is_default: bool
) -> list[dict[str, Any]]:
    if is_default:
        return client.commits(owner, repo, branch, inst)
    try:
        return client.commits(owner, repo, branch, inst, per_page=MAX_NON_DEFAULT_BRANCH_COMMITS)
    except TypeError:
        return client.commits(owner, repo, branch, inst)


def sync_activity(
    session: Session,
    client,
    link: GithubRepoLink,
    totals: dict[str, int],
    now: datetime,
    resolver: AuthorResolver,
) -> list[GithubActivity]:
    """同步一个仓库的活动；返回这次新入库的提交（给任务号匹配用）。"""
    for key in ("commits", "pulls", "ci_runs", "deleted_sources"):
        totals.setdefault(key, 0)
    owner, repo, inst = link.owner, link.repo, link.installation_id
    branches = _discover_branches(client, owner, repo, link.default_branch, inst)

    # 并发拉取各分支提交、PR 与 CI 运行，避免多次串行 HTTP 往返拖慢同步。
    with ThreadPoolExecutor(max_workers=min(8, len(branches) + 2)) as pool:
        branch_futures = [
            (
                idx == 0,
                branch,
                pool.submit(
                    _fetch_branch_commits, client, owner, repo, branch, inst, is_default=(idx == 0)
                ),
            )
            for idx, branch in enumerate(branches)
        ]
        pulls_future = pool.submit(client.pulls, owner, repo, inst)
        runs_future = pool.submit(client.workflow_runs, owner, repo, inst)

        commit_map: dict[str, tuple[dict[str, Any], list[str]]] = {}
        commits: list[dict[str, Any]] = []
        for is_default, branch, future in branch_futures:
            try:
                branch_commits = future.result()
            except ApiError:
                if is_default:
                    raise
                logger.info("skip branch commits for %s/%s@%s", owner, repo, branch)
                continue
            for item in branch_commits:
                sha = item.get("sha")
                if not isinstance(sha, str) or not sha:
                    continue
                if sha not in commit_map:
                    commit_map[sha] = (item, [branch])
                    commits.append(item)
                elif branch not in commit_map[sha][1]:
                    commit_map[sha][1].append(branch)
        pulls = pulls_future.result()
        runs = runs_future.result()

    # 按提交时间从新到旧排序，确保优先获取最新提交的文件差异
    commits.sort(
        key=lambda item: _parse_time(((item.get("commit") or {}).get("author") or {}).get("date")),
        reverse=True,
    )

    existing = {
        (row.kind, row.external_id): row
        for row in session.scalars(select(GithubActivity).where(GithubActivity.link_id == link.id))
    }
    new_commits: list[GithubActivity] = []

    # 并发拉取最新缺失文件差异的提交详情（纯只读 HTTP，不触碰数据库会话）
    detail_reader = getattr(client, "commit_detail", None)
    fetched_details: dict[str, dict[str, Any]] = {}
    if callable(detail_reader):
        detail_shas: list[str] = []
        for item in commits:
            sha = item["sha"]
            existing_row = existing.get(("commit", sha))
            if (
                existing_row is None
                or not isinstance(existing_row.detail, dict)
                or existing_row.detail.get("files_fetched") is not True
            ):
                detail_shas.append(sha)
                if len(detail_shas) >= MAX_COMMIT_DETAIL_PER_SYNC:
                    break
        if detail_shas:
            with ThreadPoolExecutor(max_workers=min(10, len(detail_shas))) as pool:
                detail_futures = {
                    sha: pool.submit(detail_reader, owner, repo, sha, inst) for sha in detail_shas
                }
                for sha, future in detail_futures.items():
                    try:
                        raw_detail = future.result()
                        if not isinstance(raw_detail, dict):
                            raise ApiError(503, "GITHUB_UNAVAILABLE", "提交详情格式不正确。")
                        fetched_details[sha] = raw_detail
                    except (ApiError, TypeError, ValueError) as exc:
                        logger.info(
                            "commit detail unavailable for %s: %s",
                            sha[:12],
                            getattr(exc, "code", type(exc).__name__),
                        )

    for item in commits:
        sha = item["sha"]
        commit_branches = commit_map[sha][1]
        primary_branch = commit_branches[0] if commit_branches else link.default_branch
        info = item.get("commit") or {}
        author = info.get("author") or {}
        message = info.get("message") or ""
        account = item.get("author") or {}
        account_id = _github_account_id(account)
        login = account.get("login")
        email = author.get("email")
        existing_row = existing.get(("commit", sha))
        detail = (
            dict(_source_detail(existing_row.detail))
            if existing_row is not None
            and isinstance(existing_row.detail, dict)
            and existing_row.detail.get("files_fetched") is True
            else {"sha": sha, "branch": primary_branch}
        )
        detail["branch"] = primary_branch
        if len(commit_branches) > 1 or primary_branch != link.default_branch:
            detail["branches"] = commit_branches
        if sha in fetched_details:
            files, files_truncated, stats = _commit_detail(fetched_details[sha])
            detail.update(
                {"files_fetched": True, "files": files, "files_truncated": files_truncated}
            )
            detail.update(stats)
        _upsert(
            session, link, existing, totals, now, kind="commit", external_id=sha,
            account_id=account_id,
            values={
                "title": _line(message) or f"提交 {sha[:7]}",
                "summary": message[:30000],
                "state": None,
                "author_login": login,
                "author_name": (author.get("name") or login or "未知作者")[:240],
                "author_email": email,
                "author_user_id": resolver.resolve(account_id),
                "url": _safe_url(item.get("html_url")),
                "detail": detail,
                "occurred_at": _parse_time(author.get("date")),
            },
            new_commits=new_commits,
        )  # fmt: skip

    for item in pulls:
        number = str(item["number"])
        account = item.get("user") or {}
        account_id = _github_account_id(account)
        login = account.get("login")
        state = "merged" if item.get("merged_at") else item.get("state", "open")
        _upsert(
            session, link, existing, totals, now, kind="pull_request", external_id=number,
            account_id=account_id,
            values={
                "title": f"#{number} {item.get('title') or ''}".strip()[:240],
                "summary": (item.get("body") or "")[:30000],
                "state": state,
                "author_login": login,
                "author_name": (login or "未知作者")[:240],
                "author_email": None,
                "author_user_id": resolver.resolve(account_id),
                "url": _safe_url(item.get("html_url")),
                "detail": {
                    "number": item["number"],
                    "head": (item.get("head") or {}).get("ref"),
                    "base": (item.get("base") or {}).get("ref"),
                    "draft": bool(item.get("draft")),
                },
                "occurred_at": _parse_time(item.get("updated_at") or item.get("created_at")),
            },
            new_commits=new_commits,
        )  # fmt: skip

    for item in runs:
        run_id = str(item["id"])
        account = item.get("actor") or {}
        account_id = _github_account_id(account)
        login = account.get("login")
        state = item.get("conclusion") or item.get("status") or "unknown"
        _upsert(
            session, link, existing, totals, now, kind="ci_run", external_id=run_id,
            account_id=account_id,
            values={
                "title": f"{item.get('name') or 'CI'} #{item.get('run_number', '')}: {state}"[:240],
                "summary": (
                    f"{item.get('head_branch') or ''} {str(item.get('head_sha') or '')[:7]} "
                    f"{item.get('event') or ''}"
                ).strip(),
                "state": state,
                "author_login": login,
                "author_name": (login or "GitHub Actions")[:240],
                "author_email": None,
                "author_user_id": resolver.resolve(account_id),
                "url": _safe_url(item.get("html_url")),
                "detail": {
                    "run_number": item.get("run_number"),
                    "head_sha": item.get("head_sha"),
                    "head_branch": item.get("head_branch"),
                    "event": item.get("event"),
                },
                "occurred_at": _parse_time(item.get("created_at")),
            },
            new_commits=new_commits,
        )  # fmt: skip

    session.flush()
    _mark_deleted(session, client, link, existing, commits, runs, totals, now)
    return new_commits


def _mark_deleted(session, client, link, existing, commits, runs, totals, now) -> None:
    """窗口内本该出现却没出现的提交/CI 运行：向 GitHub 逐个确认后才标记删除。"""
    verified = 0
    for kind, fetched, checker in (
        ("commit", commits, "commit_exists"),
        ("ci_run", runs, "run_exists"),
    ):
        if not fetched:
            continue  # 没读到任何数据时没有可比较的窗口，不判断
        seen = {str(i["sha"] if kind == "commit" else i["id"]) for i in fetched}
        times = [
            _parse_time(
                ((i.get("commit") or {}).get("author") or {}).get("date")
                if kind == "commit"
                else i.get("created_at")
            )
            for i in fetched
        ]
        oldest = min(times)
        for (row_kind, external_id), row in list(existing.items()):
            if row_kind != kind or row.deleted or external_id in seen or row.occurred_at < oldest:
                continue
            if verified >= MAX_VERIFY_PER_SYNC:
                return
            verified += 1
            if getattr(client, checker)(link.owner, link.repo, external_id, link.installation_id):
                continue  # 还在（例如不在默认分支的窗口里），保持原样
            row.deleted, row.revision, row.synced_at = True, f"deleted:{external_id}", now
            totals["deleted_sources"] += 1
    session.flush()


def associate_new_commits(
    session: Session, actor: User, project_id: UUID, commits: list[GithubActivity]
) -> int:
    """对新入库的提交调用 C 的任务号匹配；单个失败只跳过，不影响同步。"""
    if not commits:
        return 0
    from app.modules.c.activity_service import auto_associate_github_commit

    port = DatabaseGithubActivityPort(lambda: _Reuse(session))
    associated = 0
    for commit in commits:
        try:
            with session.begin_nested():
                state = auto_associate_github_commit(session, actor, project_id, commit.id, port)
            associated += 1 if state and state.get("task_id") else 0
        except ApiError as exc:
            logger.info("skip auto-associate for %s: %s", commit.external_id[:7], exc.code)
    return associated


class _Reuse:
    """让端口复用调用方的会话（同一事务内能读到刚写入的行），退出时不关闭。"""

    def __init__(self, session: Session) -> None:
        self._session = session

    def __enter__(self) -> Session:
        return self._session

    def __exit__(self, *exc) -> bool:
        return False


# ---------------------------------------------------------------- C 的活动页读取


def _row_actor_account_id(row: GithubActivity) -> int | None:
    detail = row.detail if isinstance(row.detail, dict) else None
    raw = detail.get(_ACTOR_ACCOUNT_ID) if detail else None
    if isinstance(raw, int) and not isinstance(raw, bool):
        return raw
    if isinstance(raw, str) and raw.isdigit():
        return int(raw)
    return None


def _record(
    row: GithubActivity,
    author_id: UUID | None,
    author_name: str | None = None,
) -> ActivitySourceRecord:
    if row.deleted:
        title, summary = f"[已删除] {row.kind} {row.external_id[:12]}", ""
        content = {"deleted": True, "kind": row.kind, "external_id": row.external_id}
    else:
        title, summary = row.title, row.summary
        content = {
            "kind": row.kind,
            "external_id": row.external_id,
            "title": row.title,
            "state": row.state,
            "author_login": row.author_login,
            **_source_detail(row.detail),
        }
        if row.kind == "commit":
            content["message"] = row.summary
    resolved_name = (author_name or "").strip() or row.author_name or row.author_login or "未知作者"
    return ActivitySourceRecord(
        id=row.id,
        title=title or f"{row.kind} {row.external_id[:12]}",
        summary=summary,
        author_id=author_id,
        author_name=resolved_name[:240],
        occurred_at=row.occurred_at,
        kind=row.kind,
        source=VerifiedSource(
            project_id=row.project_id,
            source_type="github",
            identity=f"{row.kind}:{row.external_id}",
            revision=row.revision,
            content=content,
            source_url=None if row.deleted else row.url,
            source_reference_id=row.id,
            availability="deleted" if row.deleted else "available",
        ),
        group_id=None,
    )


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def github_filters(project_id: UUID, query: ActivitySourceQuery) -> list:
    filters = [GithubActivity.project_id == project_id]
    if query.author_id is not None:
        filters.append(_verified_author_id() == query.author_id)
    if query.record_kind:
        filters.append(GithubActivity.kind == query.record_kind)
    if query.since is not None:
        filters.append(GithubActivity.occurred_at >= query.since)
    if query.until is not None:
        filters.append(GithubActivity.occurred_at <= query.until)
    if query.q:
        pattern = f"%{_escape_like(query.q)}%"
        filters.append(
            GithubActivity.title.ilike(pattern, escape="\\")
            | GithubActivity.summary.ilike(pattern, escape="\\")
        )
    if query.include_ids is not None:
        filters.append(GithubActivity.id.in_(query.include_ids))
    if query.exclude_ids:
        filters.append(GithubActivity.id.notin_(query.exclude_ids))
    return filters


class DatabaseGithubActivityPort:
    """C 活动页和证据页的 GitHub 实现：读本地快照，权限按项目成员检查。"""

    def __init__(self, session_factory) -> None:
        self._session_factory = session_factory

    def _check(self, session: Session, project_id: UUID, actor_id: UUID, source_type: str) -> None:
        if source_type != "github":
            raise ApiError(503, "ACTIVITY_SOURCE_UNAVAILABLE", "该来源尚未接入。")
        permissions.require_project_member(
            session, session.get(User, actor_id), project_id, write=False
        )

    def query(
        self, *, project_id: UUID, actor_id: UUID, source_type: str, query: ActivitySourceQuery
    ) -> ActivitySourcePage:
        with self._session_factory() as session:
            self._check(session, project_id, actor_id, source_type)
            if query.group_id:
                return ActivitySourcePage(items=(), total=0)  # GitHub 记录没有分组
            if query.include_ids is not None and len(query.include_ids) == 0:
                return ActivitySourcePage(items=(), total=0)
            filters = github_filters(project_id, query)
            total = session.scalar(select(func.count()).select_from(GithubActivity).where(*filters))
            rows = session.execute(
                select(GithubActivity, _verified_author_id())
                .where(*filters)
                .order_by(GithubActivity.occurred_at.desc(), GithubActivity.id.asc())
                .offset((query.page - 1) * query.page_size)
                .limit(query.page_size)
            ).all()
            directory = (
                _load_project_member_directory(session, project_id, active_only=True)
                if rows
                else None
            )
            return ActivitySourcePage(
                items=tuple(
                    _record(
                        row,
                        author_id,
                        directory.display_name_for_row(row, author_id) if directory else None,
                    )
                    for row, author_id in rows
                ),
                total=total or 0,
            )

    def get(
        self, *, project_id: UUID, actor_id: UUID, source_type: str, source_id: UUID
    ) -> ActivitySourceRecord:
        with self._session_factory() as session:
            self._check(session, project_id, actor_id, source_type)
            result = session.execute(
                select(GithubActivity, _verified_author_id()).where(
                    GithubActivity.id == source_id, GithubActivity.project_id == project_id
                )
            ).one_or_none()
            if result is None:
                raise ApiError(404, "ACTIVITY_NOT_FOUND", "记录不存在。")
            row, author_id = result
            directory = _load_project_member_directory(session, project_id, active_only=True)
            return _record(row, author_id, directory.display_name_for_row(row, author_id))


class CompositeActivityPort:
    """按来源类型把 C 的读取分给飞书或 GitHub 的实现。"""

    def __init__(self, feishu, github) -> None:
        self._ports = {"feishu": feishu, "github": github}

    def query(self, *, source_type: str, **kwargs):
        return self._ports[source_type].query(source_type=source_type, **kwargs)

    def get(self, *, source_type: str, **kwargs):
        return self._ports[source_type].get(source_type=source_type, **kwargs)


def list_activity(
    session: Session,
    actor: User,
    project_id: UUID,
    *,
    kind: str | None = None,
    author_id: UUID | None = None,
    page: int = 1,
    page_size: int = 20,
) -> tuple[list[tuple[GithubActivity, UUID | None]], int]:
    """项目成员查看本项目的 GitHub 活动（新的在前）。"""
    permissions.require_project_member(session, actor, project_id, write=False)
    if kind is not None and kind not in KINDS:
        raise ApiError(422, "INVALID_ACTIVITY_KIND", "kind 只能是 commit、pull_request 或 ci_run。")
    where = github_filters(project_id, ActivitySourceQuery(record_kind=kind, author_id=author_id))
    total = session.scalar(select(func.count()).select_from(GithubActivity).where(*where)) or 0
    rows = session.execute(
        select(GithubActivity, _verified_author_id())
        .where(*where)
        .order_by(GithubActivity.occurred_at.desc(), GithubActivity.id.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()
    return [(row, verified_author_id) for row, verified_author_id in rows], total


def _extract_commit_diff_stats(detail: Any) -> tuple[int, int, int, bool]:
    """从 GithubActivity.detail 提取单条提交的新增行、删除行、变更文件数及是否含统计。"""
    if not isinstance(detail, dict):
        return 0, 0, 0, False
    additions = detail.get("additions") if type(detail.get("additions")) is int else None
    deletions = detail.get("deletions") if type(detail.get("deletions")) is int else None
    files = detail.get("files") if isinstance(detail.get("files"), list) else None
    changed_files = (
        detail.get("changed_files")
        if type(detail.get("changed_files")) is int
        else (len(files) if files is not None else 0)
    )
    if additions is None and files is not None:
        additions = sum(
            item.get("additions", 0)
            for item in files
            if isinstance(item, dict) and type(item.get("additions")) is int
        )
    if deletions is None and files is not None:
        deletions = sum(
            item.get("deletions", 0)
            for item in files
            if isinstance(item, dict) and type(item.get("deletions")) is int
        )
    has_stats = bool(
        detail.get("files_fetched") is True or additions is not None or deletions is not None
    )
    return max(0, additions or 0), max(0, deletions or 0), max(0, changed_files or 0), has_stats


_EXCLUDED_BOT_TOKENS = frozenset(
    {
        "claude",
        "claude[bot]",
        "anthropic",
        "dependabot",
        "dependabot[bot]",
        "github-actions",
        "github-actions[bot]",
        "renovate",
        "renovate[bot]",
        "copilot",
        "copilot[bot]",
        "codecov",
        "codecov[bot]",
        "snyk-bot",
        "greenkeeper[bot]",
        "mergify[bot]",
        "openai",
        "codex",
        "cursor",
        "cursoragent",
    }
)
_EXCLUDED_BOT_EMAIL_DOMAINS = (
    "@anthropic.com",
    "@bots.github.com",
    "@openai.com",
)
_STATS_RANGE_DAYS = {"7d": 7, "14d": 14, "30d": 30}
_NOREPLY_EMAIL_RE = re.compile(r"^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$")
_HANDLE_FOLD = str.maketrans({"0": "o", "1": "l"})


def _normalize_handle(value: str | None) -> str:
    """规范化用户名/别名：去分隔符与空格、转小写并折叠常见同形字符（0↔o、1↔l）。"""
    if not value:
        return ""
    cleaned = (
        value.strip().lower().replace("-", "").replace("_", "").replace(".", "").replace(" ", "")
    )
    return cleaned.translate(_HANDLE_FOLD)


def _email_handle_candidates(email_norm: str) -> list[str]:
    """从提交邮箱中提取可用于匹配成员 GitHub 别名的候选词。"""
    if not email_norm or "@" not in email_norm:
        return []
    noreply_match = _NOREPLY_EMAIL_RE.match(email_norm)
    if noreply_match:
        return [noreply_match.group(1)]
    local = email_norm.split("@", 1)[0]
    candidates: list[str] = [local]
    for token in re.split(r"[._\-]+", local):
        if len(token) >= 5 and token not in candidates:
            candidates.append(token)
    return candidates


def _is_edit_distance_one(a: str, b: str) -> bool:
    """判断两个规范化字符串之间的编辑距离是否不超过 1（O(n)）。"""
    if a == b:
        return True
    la, lb = len(a), len(b)
    if abs(la - lb) > 1:
        return False
    if la == lb:
        return sum(ca != cb for ca, cb in zip(a, b, strict=True)) == 1
    if la > lb:
        a, b = b, a
        la, lb = lb, la
    i = j = diffs = 0
    while i < la and j < lb:
        if a[i] != b[j]:
            diffs += 1
            if diffs > 1:
                return False
            j += 1
        else:
            i += 1
            j += 1
    return True


def _put_unique(mapping: dict[str, Any], ambiguous: set[str], key: str, value: Any) -> None:
    """仅当 key 唯一映射到单一值时保留；发生冲突时标记为歧义并移除。"""
    if not key or key in ambiguous:
        return
    if key in mapping and mapping[key] != value:
        ambiguous.add(key)
        mapping.pop(key, None)
        return
    mapping[key] = value


def _is_excluded_bot_author(login: str | None, name: str | None, email: str | None) -> bool:
    """过滤 Claude/AI 助手及自动化 Bot，不计入团队成员贡献统计。"""
    for raw in (login, name):
        text = (raw or "").strip().lower()
        if not text:
            continue
        if text.endswith("[bot]") or text in _EXCLUDED_BOT_TOKENS:
            return True
        if text.startswith("claude ") or text.startswith("claude-"):
            return True
    email_norm = (email or "").strip().lower()
    if email_norm:
        if any(email_norm.endswith(domain) for domain in _EXCLUDED_BOT_EMAIL_DOMAINS):
            return True
        if "[bot]@" in email_norm:
            return True
    return False


def _occurred_utc(value: datetime) -> datetime:
    return (value if value.tzinfo is not None else value.replace(tzinfo=UTC)).astimezone(UTC)


class _ProjectMemberDirectory:
    """项目成员姓名与 GitHub 标识映射，用于把活动/统计作者统一展示为成员真实姓名。"""

    def __init__(
        self,
        *,
        user_names: dict[UUID, str],
        user_logins: dict[UUID, str],
        uid_to_verified_account_id: dict[UUID, int],
        login_to_uid: dict[str, UUID],
        email_to_uid: dict[str, UUID],
        name_to_uid: dict[str, UUID],
        handle_to_uid: dict[str, UUID],
        member_handles: list[tuple[str, UUID]],
    ) -> None:
        self.user_names = user_names
        self.user_logins = user_logins
        self.uid_to_verified_account_id = uid_to_verified_account_id
        self.login_to_uid = login_to_uid
        self.email_to_uid = email_to_uid
        self.name_to_uid = name_to_uid
        self.handle_to_uid = handle_to_uid
        self.member_handles = member_handles

    def resolve_member_uid(
        self,
        verified_uid: UUID | None,
        login: str | None,
        raw_name: str,
        email_norm: str,
        *,
        actor_account_id: int | None = None,
    ) -> UUID | None:
        if verified_uid is not None:
            return verified_uid

        def _accept(candidate: UUID | None) -> UUID | None:
            if candidate is None:
                return None
            if actor_account_id is not None:
                verified_id = self.uid_to_verified_account_id.get(candidate)
                if verified_id is not None and verified_id != actor_account_id:
                    return None
            return candidate

        if login:
            hit = _accept(self.login_to_uid.get(login.lower()))
            if hit is not None:
                return hit
        if email_norm:
            hit = _accept(self.email_to_uid.get(email_norm))
            if hit is not None:
                return hit
            noreply = _NOREPLY_EMAIL_RE.match(email_norm)
            if noreply:
                hit = _accept(self.login_to_uid.get(noreply.group(1).lower()))
                if hit is not None:
                    return hit
        if raw_name:
            raw_lower = raw_name.lower()
            hit = _accept(self.login_to_uid.get(raw_lower) or self.name_to_uid.get(raw_lower))
            if hit is not None:
                return hit
        for cand in [login, raw_name, *_email_handle_candidates(email_norm)]:
            cand_h = _normalize_handle(cand)
            if len(cand_h) >= 4:
                hit = _accept(self.handle_to_uid.get(cand_h))
                if hit is not None:
                    return hit
        for cand in (login, raw_name):
            cand_h = _normalize_handle(cand)
            if len(cand_h) >= 6 and cand_h.isascii():
                matched_uids = {
                    uid for mh, uid in self.member_handles if _is_edit_distance_one(cand_h, mh)
                }
                if len(matched_uids) == 1:
                    hit = _accept(next(iter(matched_uids)))
                    if hit is not None:
                        return hit
        return None

    def display_name_for_row(self, row: GithubActivity, verified_uid: UUID | None) -> str:
        if verified_uid is not None:
            member_name = self.user_names.get(verified_uid)
            if member_name:
                return member_name[:240]
        elif not _is_excluded_bot_author(row.author_login, row.author_name, row.author_email):
            matched_uid = self.resolve_member_uid(
                None,
                (row.author_login or "").strip() or None,
                (row.author_name or "").strip(),
                (row.author_email or "").strip().lower(),
                actor_account_id=_row_actor_account_id(row),
            )
            if matched_uid is not None:
                member_name = self.user_names.get(matched_uid)
                if member_name:
                    return member_name[:240]
        return ((row.author_name or "").strip() or row.author_login or "未知作者")[:240]


def _load_project_member_directory(
    session: Session, project_id: UUID, *, active_only: bool = True
) -> _ProjectMemberDirectory:
    stmt = (
        select(
            User.id,
            User.name,
            User.email,
            User.github_username,
            VerifiedGithubIdentity.login,
            VerifiedGithubIdentity.github_user_id,
            GithubUserLink.login,
            SchoolEmailBinding.school_email_normalized,
            PasswordCredential.login_email_normalized,
        )
        .join(ProjectMember, ProjectMember.user_id == User.id)
        .outerjoin(VerifiedGithubIdentity, VerifiedGithubIdentity.user_id == User.id)
        .outerjoin(GithubUserLink, GithubUserLink.user_id == User.id)
        .outerjoin(SchoolEmailBinding, SchoolEmailBinding.user_id == User.id)
        .outerjoin(PasswordCredential, PasswordCredential.user_id == User.id)
        .where(ProjectMember.project_id == project_id, ProjectMember.left_at.is_(None))
    )
    if active_only:
        stmt = stmt.where(User.status == "active")
    member_rows = session.execute(stmt).all()

    user_names: dict[UUID, str] = {}
    user_logins: dict[UUID, str] = {}
    uid_to_verified_account_id: dict[UUID, int] = {}
    login_to_uid: dict[str, UUID] = {}
    ambiguous_logins: set[str] = set()
    email_to_uid: dict[str, UUID] = {}
    ambiguous_emails: set[str] = set()
    name_to_uid: dict[str, UUID] = {}
    ambiguous_names: set[str] = set()
    handle_to_uid: dict[str, UUID] = {}
    ambiguous_handles: set[str] = set()
    member_handle_pairs: set[tuple[str, UUID]] = set()

    for (
        uid,
        name,
        email,
        gh_username,
        verified_login,
        verified_account_id,
        linked_login,
        school_email,
        login_email,
    ) in member_rows:
        cleaned_name = (name or "").strip()
        if cleaned_name:
            user_names[uid] = cleaned_name
            _put_unique(name_to_uid, ambiguous_names, cleaned_name.lower(), uid)
            name_handle = _normalize_handle(cleaned_name)
            if len(name_handle) >= 4:
                _put_unique(handle_to_uid, ambiguous_handles, name_handle, uid)
                if len(name_handle) >= 6 and name_handle.isascii():
                    member_handle_pairs.add((name_handle, uid))
        if verified_account_id is not None:
            uid_to_verified_account_id[uid] = verified_account_id
        canonical_login = (verified_login or gh_username or linked_login or "").strip()
        if canonical_login:
            user_logins[uid] = canonical_login
        for cand_login in (verified_login, gh_username, linked_login):
            l_key = (cand_login or "").strip().lower()
            if l_key:
                _put_unique(login_to_uid, ambiguous_logins, l_key, uid)
            l_handle = _normalize_handle(cand_login)
            if len(l_handle) >= 4:
                _put_unique(handle_to_uid, ambiguous_handles, l_handle, uid)
                if len(l_handle) >= 6 and l_handle.isascii():
                    member_handle_pairs.add((l_handle, uid))
        for cand_email in (email, school_email, login_email):
            e_key = (cand_email or "").strip().lower()
            if e_key:
                _put_unique(email_to_uid, ambiguous_emails, e_key, uid)

    return _ProjectMemberDirectory(
        user_names=user_names,
        user_logins=user_logins,
        uid_to_verified_account_id=uid_to_verified_account_id,
        login_to_uid=login_to_uid,
        email_to_uid=email_to_uid,
        name_to_uid=name_to_uid,
        handle_to_uid=handle_to_uid,
        member_handles=sorted(member_handle_pairs),
    )


def get_activity_stats(
    session: Session,
    actor: User,
    project_id: UUID,
    *,
    range_key: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    days: int | None = None,
) -> dict[str, Any]:
    """按成员和可选时间范围聚合本项目已同步的 GitHub 提交次数与代码增减统计（只读，自动排除机器人/Claude）。"""
    permissions.require_project_read(session, actor, project_id)

    if date_from is not None and date_to is not None and date_from > date_to:
        raise ApiError(422, "INVALID_DATE_RANGE", "开始日期不能晚于结束日期。")

    rows = session.execute(
        select(GithubActivity, _verified_author_id())
        .where(GithubActivity.project_id == project_id, GithubActivity.deleted.is_(False))
        .order_by(GithubActivity.occurred_at.desc())
    ).all()

    # 加载项目成员及其绑定信息，保证同一成员的不同 Git 别名合并为同一贡献者
    directory = _load_project_member_directory(session, project_id, active_only=False)
    user_names = directory.user_names
    user_logins = directory.user_logins
    _resolve_member_uid = directory.resolve_member_uid

    # 先收集全部非机器人提交，确定项目最早/最晚提交日期
    non_bot_rows: list[tuple[GithubActivity, UUID | None, datetime]] = []
    commit_dates: list[date] = []
    for row, verified_uid in rows:
        if _is_excluded_bot_author(row.author_login, row.author_name, row.author_email):
            continue
        occurred_utc = _occurred_utc(row.occurred_at)
        non_bot_rows.append((row, verified_uid, occurred_utc))
        if row.kind == "commit":
            commit_dates.append(occurred_utc.date())

    all_time_commits = len(commit_dates)
    earliest_commit_day = min(commit_dates) if commit_dates else None
    latest_commit_day = max(commit_dates) if commit_dates else None
    today_utc = datetime.now(UTC).date()

    # 解析生效时间范围
    if date_from is not None or date_to is not None or range_key == "custom":
        resolved_range = "custom"
        start_day = date_from or earliest_commit_day or today_utc
        end_day = date_to or latest_commit_day or today_utc
        if start_day > end_day:
            raise ApiError(422, "INVALID_DATE_RANGE", "开始日期不能晚于结束日期。")
    elif range_key is None and days is not None:
        window = max(1, min(days, 365))
        resolved_range = f"{window}d" if window in (7, 14, 30) else "custom"
        anchor = latest_commit_day or today_utc
        if latest_commit_day is not None and 0 <= (today_utc - latest_commit_day).days < window:
            anchor = today_utc
        end_day = anchor
        start_day = end_day - timedelta(days=window - 1)
    elif range_key in _STATS_RANGE_DAYS:
        resolved_range = range_key
        window = _STATS_RANGE_DAYS[range_key]
        anchor = latest_commit_day or today_utc
        if latest_commit_day is not None and 0 <= (today_utc - latest_commit_day).days < window:
            anchor = today_utc
        end_day = anchor
        start_day = end_day - timedelta(days=window - 1)
    else:
        resolved_range = "all"
        start_day = earliest_commit_day
        end_day = latest_commit_day

    extra_uids = {
        uid
        for row, uid, _ in non_bot_rows
        if row.kind == "commit" and uid is not None and uid not in user_names
    }
    if extra_uids:
        for uid, name in session.execute(select(User.id, User.name).where(User.id.in_(extra_uids))):
            if name:
                user_names[uid] = name

    # 第一遍（全量项目提交）：归并成员已确认的本地邮箱/作者名及未绑定账号的别名映射
    resolved_by_row_id: dict[UUID, UUID | None] = {}
    observed_email_to_uid: dict[str, UUID] = {}
    ambiguous_obs_emails: set[str] = set()
    observed_name_to_uid: dict[str, UUID] = {}
    ambiguous_obs_names: set[str] = set()
    unresolved_handle_to_login: dict[str, str] = {}
    ambiguous_unresolved_handles: set[str] = set()

    for row, verified_uid, _ in non_bot_rows:
        if row.kind != "commit":
            continue
        login = (row.author_login or "").strip() or None
        raw_name = (row.author_name or "").strip() or login or "未知作者"
        email_norm = (row.author_email or "").strip().lower()
        uid = _resolve_member_uid(verified_uid, login, raw_name, email_norm)
        resolved_by_row_id[row.id] = uid
        if uid is not None:
            if email_norm and not email_norm.endswith("@users.noreply.github.com"):
                _put_unique(observed_email_to_uid, ambiguous_obs_emails, email_norm, uid)
            if raw_name and raw_name != "未知作者":
                _put_unique(observed_name_to_uid, ambiguous_obs_names, raw_name.lower(), uid)
        elif login:
            login_handle = _normalize_handle(login)
            if len(login_handle) >= 4:
                _put_unique(
                    unresolved_handle_to_login,
                    ambiguous_unresolved_handles,
                    login_handle,
                    login,
                )

    total_commits = 0
    total_pull_requests = 0
    total_ci_runs = 0
    total_additions = 0
    total_deletions = 0
    commits_with_stats = 0

    by_contributor: dict[str, dict[str, Any]] = {}
    daily_counts: dict[str, dict[str, int]] = {}

    for row, _verified_uid, occurred_utc in non_bot_rows:
        day_obj = occurred_utc.date()
        if start_day is not None and day_obj < start_day:
            continue
        if end_day is not None and day_obj > end_day:
            continue

        if row.kind == "pull_request":
            total_pull_requests += 1
            continue
        if row.kind == "ci_run":
            total_ci_runs += 1
            continue
        if row.kind != "commit":
            continue

        total_commits += 1
        adds, dels, files_cnt, has_stats = _extract_commit_diff_stats(row.detail)
        total_additions += adds
        total_deletions += dels
        if has_stats:
            commits_with_stats += 1

        day_key = day_obj.isoformat()
        bucket = daily_counts.setdefault(day_key, {"commits": 0, "additions": 0, "deletions": 0})
        bucket["commits"] += 1
        bucket["additions"] += adds
        bucket["deletions"] += dels

        login = (row.author_login or "").strip() or None
        raw_name = (row.author_name or "").strip() or login or "未知作者"
        email_norm = (row.author_email or "").strip().lower()

        resolved_uid = resolved_by_row_id.get(row.id)
        if resolved_uid is None and email_norm:
            resolved_uid = observed_email_to_uid.get(email_norm)
        if resolved_uid is None and raw_name and raw_name != "未知作者":
            resolved_uid = observed_name_to_uid.get(raw_name.lower())

        if resolved_uid is not None:
            key = f"user:{resolved_uid}"
            display = user_names.get(resolved_uid) or raw_name
            canonical_login = user_logins.get(resolved_uid) or login
        elif login:
            key = f"login:{login.lower()}"
            display = raw_name
            canonical_login = login
        else:
            raw_handle = _normalize_handle(raw_name)
            matched_login = (
                unresolved_handle_to_login.get(raw_handle) if len(raw_handle) >= 4 else None
            )
            if matched_login:
                key = f"login:{matched_login.lower()}"
                display = raw_name
                canonical_login = matched_login
            else:
                key = f"name:{raw_name.lower()}"
                display = raw_name
                canonical_login = None

        entry = by_contributor.get(key)
        if entry is None:
            entry = {
                "author_key": key,
                "author_user_id": resolved_uid,
                "author_name": display,
                "author_login": canonical_login,
                "commits": 0,
                "additions": 0,
                "deletions": 0,
                "files_changed": 0,
                "commits_with_stats": 0,
                "last_commit_at": occurred_utc,
            }
            by_contributor[key] = entry
        entry["commits"] += 1
        entry["additions"] += adds
        entry["deletions"] += dels
        entry["files_changed"] += files_cnt
        if has_stats:
            entry["commits_with_stats"] += 1
        if canonical_login and not entry["author_login"]:
            entry["author_login"] = canonical_login
        if occurred_utc > entry["last_commit_at"]:
            entry["last_commit_at"] = occurred_utc

    contributors = sorted(
        by_contributor.values(),
        key=lambda item: (item["commits"], item["additions"] + item["deletions"]),
        reverse=True,
    )

    daily: list[dict[str, Any]] = []
    if start_day is not None and end_day is not None:
        span = (end_day - start_day).days + 1
        # 超长跨度（> 180 天）仅输出有数据或抽样跨度防止响应过大；常规课程项目 <= 180 天完整按天输出
        if span <= 180:
            for offset in range(span):
                day_str = (start_day + timedelta(days=offset)).isoformat()
                day_stats = daily_counts.get(
                    day_str, {"commits": 0, "additions": 0, "deletions": 0}
                )
                daily.append(
                    {
                        "date": day_str,
                        "commits": day_stats["commits"],
                        "additions": day_stats["additions"],
                        "deletions": day_stats["deletions"],
                    }
                )
        else:
            for day_str in sorted(daily_counts.keys()):
                day_stats = daily_counts[day_str]
                daily.append(
                    {
                        "date": day_str,
                        "commits": day_stats["commits"],
                        "additions": day_stats["additions"],
                        "deletions": day_stats["deletions"],
                    }
                )

    return {
        "range": resolved_range,
        "date_from": start_day.isoformat() if start_day else None,
        "date_to": end_day.isoformat() if end_day else None,
        "earliest_date": earliest_commit_day.isoformat() if earliest_commit_day else None,
        "latest_date": latest_commit_day.isoformat() if latest_commit_day else None,
        "all_time_commits": all_time_commits,
        "total_commits": total_commits,
        "total_pull_requests": total_pull_requests,
        "total_ci_runs": total_ci_runs,
        "total_additions": total_additions,
        "total_deletions": total_deletions,
        "commits_with_stats": commits_with_stats,
        "contributors": contributors,
        "daily": daily,
    }
