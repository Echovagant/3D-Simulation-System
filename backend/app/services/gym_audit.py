"""gym 动作审计：写行、回写结果、按归属查询。

只管落库，不碰物理。写库失败一律抛 503——调用方据此停止推进，
因为「物理推进了但没有审计行」是不允许的状态。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass
from itertools import chain
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import GymStepLog
from app.schemas import GymStepLogItem, GymVec3

logger = logging.getLogger(__name__)

AUDIT_PAGE_SIZE = 200


def record_step(
    session: Session,
    *,
    owner_token: str,
    session_id: str,
    round_index: int,
    step_index: int,
    force_x: float,
    force_z: float,
    force_limit: float,
    applied: bool,
    latency_ms: int,
    error_code: str | None = None,
    agent_uuid: str | None = None,
    source: str | None = None,
    source_meta: Mapping[str, Any] | None = None,
    snapshot: Mapping[str, Any] | None = None,
) -> GymStepLog:
    """写一行审计并立即 commit。失败抛 503，调用方不得推进物理。

    ``snapshot`` 只在被拒的行上由这里直接写入（物理没动，当场的状态就是结果）；
    正常推进的行等物理走完再由 ``finish_step`` 回写。
    """
    row = GymStepLog(
        owner_token=owner_token,
        session_id=session_id,
        agent_uuid=agent_uuid,
        round_index=round_index,
        step_index=step_index,
        force_x=force_x,
        force_z=force_z,
        force_limit=force_limit,
        applied=applied,
        latency_ms=latency_ms,
        error_code=error_code,
        source=source,
        source_meta=dict(source_meta) if source_meta is not None else None,
        snapshot=dict(snapshot) if snapshot is not None else None,
    )
    session.add(row)
    try:
        session.commit()
    except (SQLAlchemyError, RuntimeError) as exc:
        session.rollback()
        raise ApiError(
            status_code=503,
            code="gym_audit_unavailable",
            message="审计不可用，仿真已停止推进",
        ) from exc
    session.refresh(row)
    return row


def finish_step(
    session: Session,
    log_id: int,
    *,
    applied: bool,
    error_code: str | None = None,
    distance: float | None = None,
    reward: float | None = None,
    terminated: bool = False,
    truncated: bool = False,
    latency_ms: int,
    snapshot: Mapping[str, Any] | None = None,
) -> None:
    """回写这一步的结果。物理推进失败时把 applied 改 false。"""
    row = session.get(GymStepLog, log_id)
    if row is None:
        return
    row.applied = applied
    row.error_code = error_code
    row.distance = distance
    row.reward = reward
    row.terminated = terminated
    row.truncated = truncated
    row.latency_ms = latency_ms
    row.snapshot = dict(snapshot) if snapshot is not None else None
    try:
        session.commit()
    except (SQLAlchemyError, RuntimeError) as exc:
        # 行已存在，证据不丢；二次写失败退到日志告警，不再抛
        logger.warning("审计结果回写失败，log_id=%s：%s", log_id, exc)
        session.rollback()


@dataclass(frozen=True)
class LogPage:
    """审计日志的一页：页内的行 + 这个范围里一共多少行 + 两头还有没有没取到的。"""

    rows: list[GymStepLog]
    # 范围 = 这个 owner 的这个会话（带了回合过滤就只算那一回合），与游标无关
    total: int
    has_older: bool
    has_newer: bool


def list_logs(
    session: Session,
    owner_token: str,
    session_id: str,
    *,
    round_index: int | None = None,
    limit: int = AUDIT_PAGE_SIZE,
    after_id: int | None = None,
    before_id: int | None = None,
) -> LogPage:
    """按归属取一页日志，页内按写入先后（id 升序）。

    不给游标取最新的 ``limit`` 行；``after_id`` 取它之后的（增量轮询用），
    ``before_id`` 取它之前的（往前翻页用）。``has_older`` / ``has_newer`` 说的是
    请求的范围（含游标）里这一页之外还有没有行，调用方据此决定要不要接着取，
    不用靠「取回来正好等于 limit」去猜。``total`` 是整个范围（不含游标）的行数。

    按写入先后排，不按 step_index：重置回合后步数从头数，
    按 step_index 排会把后一回合的开头排到前一回合的前面去。
    """
    scope = [GymStepLog.owner_token == owner_token, GymStepLog.session_id == session_id]
    if round_index is not None:
        scope.append(GymStepLog.round_index == round_index)
    # 给了 after_id 就从它往后从早到晚取；否则一律从最新的一头往回取，再翻成升序
    forward = after_id is not None
    cursors: list[Any] = []
    if forward:
        cursors.append(GymStepLog.id > after_id)
    if before_id is not None:
        cursors.append(GymStepLog.id < before_id)
    window = [*scope, *cursors]

    order = GymStepLog.id.asc() if forward else GymStepLog.id.desc()
    rows = list(session.scalars(select(GymStepLog).where(*window).order_by(order).limit(limit)))
    if not forward:
        rows.reverse()

    # 范围内的总数不带游标：界面写「一共多少条」时不会被游标截掉
    total = session.scalar(select(func.count()).select_from(GymStepLog).where(*scope)) or 0
    if not rows:
        return LogPage(rows=[], total=total, has_older=False, has_newer=False)

    def any_beyond(clause: Any) -> bool:
        """请求的范围（含游标）里，这一页之外还有没有行。"""
        stmt = select(GymStepLog.id).where(*window, clause).limit(1)
        return session.scalars(stmt).first() is not None

    return LogPage(
        rows=rows,
        total=total,
        has_older=any_beyond(GymStepLog.id < rows[0].id),
        has_newer=any_beyond(GymStepLog.id > rows[-1].id),
    )


def get_log(
    session: Session,
    owner_token: str,
    session_id: str,
    log_id: int,
) -> GymStepLog | None:
    """按 id 取一行；不是这个 owner 的这个会话的行，一律当作不存在。"""
    stmt = select(GymStepLog).where(
        GymStepLog.owner_token == owner_token,
        GymStepLog.session_id == session_id,
        GymStepLog.id == log_id,
    )
    return session.scalars(stmt).first()


def agent_position(row: GymStepLog) -> GymVec3 | None:
    """这一行的智能体在走完这一步之后的位置；没有快照的行返回 None。

    列表不带快照，但轨迹线要知道每一步之后物体在哪——从这里取出来单给，
    界面不必为了画线把每一步的快照都拉一遍。
    """
    snapshot = row.snapshot
    if not snapshot:
        return None
    uuid = row.agent_uuid
    if uuid:
        for item in chain(snapshot.get("agents") or (), snapshot.get("objects") or ()):
            if item.get("uuid") == uuid:
                return _vec3(item.get("position"))
        return None
    # 多智能体上线之前写的旧行只留了主智能体
    agent = snapshot.get("agent")
    return _vec3(agent.get("position")) if agent else None


def _vec3(value: Any) -> GymVec3 | None:
    if not isinstance(value, Mapping):
        return None
    try:
        return GymVec3(x=float(value["x"]), y=float(value["y"]), z=float(value["z"]))
    except (KeyError, TypeError, ValueError):
        return None


def log_item(row: GymStepLog, *, with_snapshot: bool = False) -> GymStepLogItem:
    """一行审计留档的对外形状。

    列表接口不带快照（每行 500 字节上下，300 步就是一大包，轮询时白传），
    只给「有没有快照」和智能体位置；回看某一步时再按 id 单取带快照的那一行。
    """
    return GymStepLogItem(
        id=row.id,
        ts=row.ts,
        owner_token=row.owner_token,
        session_id=row.session_id,
        agent_uuid=row.agent_uuid,
        round_index=row.round_index,
        step_index=row.step_index,
        force_x=row.force_x,
        force_z=row.force_z,
        force_limit=row.force_limit,
        applied=row.applied,
        error_code=row.error_code,
        distance=row.distance,
        reward=row.reward,
        terminated=row.terminated,
        truncated=row.truncated,
        latency_ms=row.latency_ms,
        source=row.source,
        source_meta=row.source_meta,
        agent_position=agent_position(row),
        has_snapshot=row.snapshot is not None,
        snapshot=row.snapshot if with_snapshot else None,
    )
