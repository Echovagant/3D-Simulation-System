"""llm failure evidence

Revision ID: 0015_llm_failure_evidence
Revises: 0014_gym_step_trace
Create Date: 2026-12-07

调用记录补四类留证（都可空，旧行保持 NULL）：
- ``provider_status_code`` 厂商的 HTTP 状态码（401 / 429 / 503……）
- ``provider_message``     厂商原话（脱敏、截到 240 字符）
- ``failure_kind``         统一失败分类（services/llm_failures.FailureKind）
- ``attempt_no``           同一次请求里对这家厂商的第几次尝试（网络失败自动重试时为 2）

以前只有粗分类 ``error_code``：域名解析失败与超时混成 ``upstream_unreachable``，
看记录分不清是额度、Key 还是网络。现在每次尝试都留得下「厂商怎么说的」。
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0015_llm_failure_evidence"
down_revision: str | None = "0014_gym_step_trace"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("llm_call_audit", sa.Column("provider_status_code", sa.Integer(), nullable=True))
    op.add_column("llm_call_audit", sa.Column("provider_message", sa.Text(), nullable=True))
    op.add_column("llm_call_audit", sa.Column("failure_kind", sa.String(length=64), nullable=True))
    op.add_column("llm_call_audit", sa.Column("attempt_no", sa.Integer(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("llm_call_audit") as batch:
        batch.drop_column("attempt_no")
        batch.drop_column("failure_kind")
        batch.drop_column("provider_message")
        batch.drop_column("provider_status_code")