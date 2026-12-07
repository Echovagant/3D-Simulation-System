"""Gym 会话的场地留档：建会话时写入，回放时按 sessionId 取回。

会话是内存态（进程重启即清空，评测 run 跑完也会销毁），但回放不该因此失效：
场地（场景文档 + 目标点 + 步数上限）留在库里，几何类型与尺寸才画得对。
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import GymSessionScene

# 场景文档的序列化大小上限：场景是用户给的原始 JSON，得有个边界，
# 免得有人拿一个几 MB 的场景把库和回放都打爆
MAX_SCENE_CHARS = 128_000


def record_scene(
    session: Session,
    *,
    session_id: str,
    owner_token: str,
    scene: Mapping[str, Any],
    agent_uuid: str | None,
    target_x: float,
    target_z: float,
    max_steps: int,
    agents: Sequence[Mapping[str, Any]] = (),
) -> GymSessionScene:
    """建会话时把场地写进库里。超过大小上限就 422，不截断（截断了回放就是错的）。"""
    size = len(json.dumps(scene, ensure_ascii=False))
    if size > MAX_SCENE_CHARS:
        raise ApiError(
            status_code=422,
            code="gym_scene_too_large",
            message=(
                f"场景文档 {size} 字符，超过上限 {MAX_SCENE_CHARS}："
                "请减少物体数量或简化场景后再建会话"
            ),
        )
    row = GymSessionScene(
        session_id=session_id,
        owner_token=owner_token,
        scene=dict(scene),
        agent_uuid=agent_uuid,
        target_x=target_x,
        target_z=target_z,
        max_steps=max_steps,
        agents=[dict(item) for item in agents],
    )
    session.add(row)
    session.commit()
    return row


def get_scene(session: Session, owner_token: str, session_id: str) -> GymSessionScene | None:
    """按 owner + sessionId 取场地；不是自己的或不存在都返回 None（越权不能靠猜 id）。"""
    stmt = select(GymSessionScene).where(
        GymSessionScene.session_id == session_id,
        GymSessionScene.owner_token == owner_token,
    )
    return session.scalars(stmt).first()
