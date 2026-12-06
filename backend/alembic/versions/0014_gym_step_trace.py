"""gym step trace

Revision ID: 0014_gym_step_trace
Revises: 0013_render_models
Create Date: 2026-12-06

审计行补三类留档（都可空，旧行保持 NULL）：
- ``source``      动作来源：manual / llm / rule / client
- ``source_meta`` 来源明细（模型、提示词版本、是否收窄、token、评测任务号……）
- ``snapshot``    这一步之后的全场观测，回放与画轨迹用
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0014_gym_step_trace"
down_revision: str | None = "0013_render_models"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("gym_step_logs", sa.Column("source", sa.String(length=16), nullable=True))
    op.add_column("gym_step_logs", sa.Column("source_meta", sa.JSON(), nullable=True))
    op.add_column("gym_step_logs", sa.Column("snapshot", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("gym_step_logs") as batch:
        batch.drop_column("snapshot")
        batch.drop_column("source_meta")
        batch.drop_column("source")
