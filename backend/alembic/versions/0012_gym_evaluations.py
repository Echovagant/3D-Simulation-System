"""gym evaluations

Revision ID: 0012_gym_evaluations
Revises: 0011_gym_multi_agent
Create Date: 2026-11-23
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0012_gym_evaluations"
down_revision: str | None = "0011_gym_multi_agent"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "gym_evaluation_jobs",
        sa.Column("job_id", sa.String(length=64), nullable=False),
        sa.Column("owner_token", sa.String(length=128), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("label", sa.String(length=200), nullable=True),
        sa.Column("total", sa.Integer(), nullable=False),
        sa.Column("done", sa.Integer(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("request_json", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("job_id"),
    )
    op.create_index("ix_gym_evaluation_jobs_owner_token", "gym_evaluation_jobs", ["owner_token"])
    op.create_index("ix_gym_evaluation_jobs_status", "gym_evaluation_jobs", ["status"])
    op.create_table(
        "gym_evaluation_runs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("job_id", sa.String(length=64), nullable=False),
        sa.Column("run_index", sa.Integer(), nullable=False),
        sa.Column("payload_json", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["job_id"], ["gym_evaluation_jobs.job_id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_gym_evaluation_runs_job_id", "gym_evaluation_runs", ["job_id"])


def downgrade() -> None:
    op.drop_index("ix_gym_evaluation_runs_job_id", table_name="gym_evaluation_runs")
    op.drop_table("gym_evaluation_runs")
    op.drop_index("ix_gym_evaluation_jobs_status", table_name="gym_evaluation_jobs")
    op.drop_index("ix_gym_evaluation_jobs_owner_token", table_name="gym_evaluation_jobs")
    op.drop_table("gym_evaluation_jobs")
