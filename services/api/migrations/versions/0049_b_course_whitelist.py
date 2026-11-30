"""Add course whitelist toggle and whitelist entries table.

Revision ID: 0049
Revises: 0048
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy import inspect

revision: str = "0049"
down_revision: str | None = "0048"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    tables = set(inspector.get_table_names())

    if "b_course_join_policies" in tables:
        policy_columns = {col["name"] for col in inspector.get_columns("b_course_join_policies")}
        if "whitelist_enabled" not in policy_columns:
            op.add_column(
                "b_course_join_policies",
                sa.Column(
                    "whitelist_enabled",
                    sa.Boolean(),
                    server_default=sa.text("false"),
                    nullable=False,
                ),
            )

    if "b_course_whitelist_entries" not in tables:
        op.create_table(
            "b_course_whitelist_entries",
            sa.Column("id", sa.Uuid(), nullable=False),
            sa.Column("course_id", sa.Uuid(), nullable=False),
            sa.Column("name", sa.String(length=120), nullable=True),
            sa.Column("student_number", sa.String(length=64), nullable=True),
            sa.Column("email", sa.String(length=255), nullable=True),
            sa.Column("user_id", sa.Uuid(), nullable=True),
            sa.Column("created_by", sa.Uuid(), nullable=True),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                server_default=sa.text("now()"),
                nullable=False,
            ),
            sa.ForeignKeyConstraint(["course_id"], ["courses.id"], ondelete="CASCADE"),
            sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="SET NULL"),
            sa.ForeignKeyConstraint(["created_by"], ["users.id"], ondelete="SET NULL"),
            sa.PrimaryKeyConstraint("id"),
        )

    existing_indexes = {idx["name"] for idx in inspector.get_indexes("b_course_whitelist_entries")}
    if "ix_b_course_whitelist_entries_course_id" not in existing_indexes:
        op.create_index(
            "ix_b_course_whitelist_entries_course_id",
            "b_course_whitelist_entries",
            ["course_id"],
            unique=False,
        )
    if "uq_b_course_whitelist_entries_course_student_number" not in existing_indexes:
        op.create_index(
            "uq_b_course_whitelist_entries_course_student_number",
            "b_course_whitelist_entries",
            ["course_id", sa.text("lower(student_number)")],
            unique=True,
            postgresql_where=sa.text("student_number IS NOT NULL"),
            sqlite_where=sa.text("student_number IS NOT NULL"),
        )
    if "uq_b_course_whitelist_entries_course_email" not in existing_indexes:
        op.create_index(
            "uq_b_course_whitelist_entries_course_email",
            "b_course_whitelist_entries",
            ["course_id", sa.text("lower(email)")],
            unique=True,
            postgresql_where=sa.text("email IS NOT NULL"),
            sqlite_where=sa.text("email IS NOT NULL"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = inspect(bind)
    tables = set(inspector.get_table_names())

    if "b_course_whitelist_entries" in tables:
        existing_indexes = {
            idx["name"] for idx in inspector.get_indexes("b_course_whitelist_entries")
        }
        for idx_name in (
            "uq_b_course_whitelist_entries_course_email",
            "uq_b_course_whitelist_entries_course_student_number",
            "ix_b_course_whitelist_entries_course_id",
        ):
            if idx_name in existing_indexes:
                op.drop_index(idx_name, table_name="b_course_whitelist_entries")
        op.drop_table("b_course_whitelist_entries")

    if "b_course_join_policies" in tables:
        policy_columns = {col["name"] for col in inspector.get_columns("b_course_join_policies")}
        if "whitelist_enabled" in policy_columns:
            op.drop_column("b_course_join_policies", "whitelist_enabled")
