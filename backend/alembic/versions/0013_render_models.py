"""render jobs: staged uploaded models

Revision ID: 0013_render_models
Revises: 0012_gym_evaluations
Create Date: 2026-11-24
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0013_render_models"
down_revision: str | None = "0012_gym_evaluations"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "render_jobs",
        sa.Column("models", sa.JSON(), nullable=False, server_default="[]"),
    )


def downgrade() -> None:
    op.drop_column("render_jobs", "models")
