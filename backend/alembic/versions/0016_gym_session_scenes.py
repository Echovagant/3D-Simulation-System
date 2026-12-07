"""gym session scenes

Revision ID: 0016_gym_session_scenes
Revises: 0015_llm_failure_evidence
Create Date: 2026-12-07

建会话时把场地存下来（``gym_session_scenes``）：场景文档、目标点、步数上限。
会话是内存态——后端重启、评测 run 销毁、外部程序建的会话，之后凭 sessionId
都能取回场地，在 3D 视口里点一步画一步。
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0016_gym_session_scenes"
down_revision: str | None = "0015_llm_failure_evidence"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "gym_session_scenes",
        sa.Column("session_id", sa.String(length=64), nullable=False),
        sa.Column("owner_token", sa.String(length=128), nullable=False),
        sa.Column("scene", sa.JSON(), nullable=False),
        sa.Column("agent_uuid", sa.String(length=64), nullable=True),
        sa.Column("target_x", sa.Float(), nullable=False),
        sa.Column("target_z", sa.Float(), nullable=False),
        sa.Column("max_steps", sa.Integer(), nullable=False),
        sa.Column("agents", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("session_id"),
    )
    op.create_index(
        "ix_gym_session_scenes_owner_token", "gym_session_scenes", ["owner_token"]
    )


def downgrade() -> None:
    op.drop_index("ix_gym_session_scenes_owner_token", table_name="gym_session_scenes")
    op.drop_table("gym_session_scenes")