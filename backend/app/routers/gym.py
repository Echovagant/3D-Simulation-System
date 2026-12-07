"""Gymnasium 会话式环境的 HTTP 接口。

七个端点：

* ``POST   /api/gym/sessions``            建会话 → 201 + 初始观测
* ``GET    /api/gym/sessions``            列出在场会话
* ``POST   /api/gym/sessions/{id}/reset`` 重建世界 → 初始观测
* ``POST   /api/gym/sessions/{id}/step``  推进一步 → 观测 + reward + terminated/truncated
* ``GET    /api/gym/sessions/{id}/logs``  取这个会话的动作审计日志（会话销毁后仍可读）
* ``GET    /api/gym/sessions/{id}/logs/{logId}`` 取一条审计行，带这一步之后的快照
* ``DELETE /api/gym/sessions/{id}``       销毁会话 → 204

场景不合法是 422 ``gym_invalid_request``；回合结束后继续 step 是
409 ``gym_episode_done``；会话不存在是 404 ``gym_session_not_found``。
会话是内存态——进程重启即清空，客户端要按这个现实写重连逻辑。

七个端点都吃 ``X-Owner-Token`` 头（软身份）：缺失即 401
``owner_token_required``；会话按 owner 隔离，越权与不存在同样回 404。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Path, Query, status
from sqlalchemy.orm import Session

from app.db import get_session
from app.errors import ApiError
from app.routers.llm import require_owner_token
from app.schemas import (
    GymAgentSpec,
    GymResetResponse,
    GymSessionCreated,
    GymSessionCreateRequest,
    GymSessionSceneResponse,
    GymSessionSummary,
    GymStepLogItem,
    GymStepLogPage,
    GymStepRequest,
    GymStepResponse,
    GymTarget,
)
from app.services import gym_audit, gym_scenes, gym_service

router = APIRouter(prefix="/gym", tags=["gym"])


@router.post(
    "/sessions",
    response_model=GymSessionCreated,
    status_code=status.HTTP_201_CREATED,
    summary="建一个 Gym 会话",
)
def create_gym_session(
    payload: GymSessionCreateRequest,
    owner_token: str = Depends(require_owner_token),
    db: Session = Depends(get_session),
) -> GymSessionCreated:
    session = gym_service.create_session(
        payload.scene,
        payload.params or None,
        owner_token=owner_token,
        agent_uuid=payload.agent_uuid,
        target_x=payload.target.x,
        target_z=payload.target.z,
        max_steps=payload.max_steps,
        agents=(
            [(item.uuid, item.target.x, item.target.z) for item in payload.agents]
            if payload.agents
            else None
        ),
    )
    # 场地留档：会话是内存态，评测销毁 / 后端重启 / 外部程序建的会话，
    # 之后都还能凭 sessionId 取回场地在 3D 视口里回放
    gym_scenes.record_scene(
        db,
        session_id=session.session_id,
        owner_token=owner_token,
        scene=session.scene,
        agent_uuid=session.agent_uuid,
        target_x=session.target_x,
        target_z=session.target_z,
        max_steps=session.max_steps,
        agents=[
            {"uuid": state.uuid, "target": {"x": state.target_x, "z": state.target_z}}
            for state in session.agents
        ],
    )
    agent = session.agent
    if agent is None or agent.body is None:
        raise ApiError(status_code=500, code="gym_agent_missing", message="智能体绑定丢了")
    # 上限按运行时质量算（rapier 0.36.1 的 mass 是 property），与 step 同一公式源
    return GymSessionCreated(
        session_id=session.session_id,
        observation=gym_service.observe(session),
        reward=0.0,
        terminated=False,
        truncated=False,
        **gym_service.params_payload(session),
    )


@router.get(
    "/sessions",
    response_model=list[GymSessionSummary],
    response_model_exclude_none=True,
    summary="列出在场会话",
)
def list_gym_sessions(
    owner_token: str = Depends(require_owner_token),
) -> list[GymSessionSummary]:
    return [GymSessionSummary(**item) for item in gym_service.list_sessions(owner_token)]


@router.post(
    "/sessions/{sessionId}/reset",
    response_model=GymResetResponse,
    summary="重建世界回到初始状态",
)
async def reset_gym_session(
    session_id: str = Path(alias="sessionId"),
    owner_token: str = Depends(require_owner_token),
) -> GymResetResponse:
    payload = await gym_service.reset_session(session_id, owner_token)
    return GymResetResponse(**payload)


@router.post(
    "/sessions/{sessionId}/step",
    response_model=GymStepResponse,
    summary="推进一步（施加水平冲量）",
)
async def step_gym_session(
    payload: GymStepRequest,
    session_id: str = Path(alias="sessionId"),
    owner_token: str = Depends(require_owner_token),
    db: Session = Depends(get_session),
) -> GymStepResponse:
    result = await gym_service.step(
        db,
        session_id,
        payload.force_x,
        payload.force_z,
        owner_token,
        actions=(
            [(item.agent_uuid, item.force_x, item.force_z) for item in payload.actions]
            if payload.actions is not None
            else None
        ),
        source=payload.source.model_dump(by_alias=True) if payload.source is not None else None,
    )
    return GymStepResponse(**result)


@router.get(
    "/sessions/{sessionId}/scene",
    response_model=GymSessionSceneResponse,
    summary="取一个会话的场地留档（销毁 / 重启后仍能回放）",
)
def get_gym_session_scene(
    session_id: str = Path(alias="sessionId"),
    owner_token: str = Depends(require_owner_token),
    db: Session = Depends(get_session),
) -> GymSessionSceneResponse:
    # 按 owner + sessionId 取，越权与不存在同样 404——不依赖内存里的会话
    row = gym_scenes.get_scene(db, owner_token, session_id)
    if row is None:
        raise ApiError(
            status_code=404,
            code="gym_session_not_found",
            message="这个会话不存在，或不是当前 owner 的",
        )
    return GymSessionSceneResponse(
        scene=row.scene,
        agent_uuid=row.agent_uuid,
        target=GymTarget(x=row.target_x, z=row.target_z),
        max_steps=row.max_steps,
        agents=[GymAgentSpec(**item) for item in row.agents],
    )


@router.get(
    "/sessions/{sessionId}/logs",
    response_model=GymStepLogPage,
    summary="取一个会话的动作审计日志（会话销毁后仍可读）",
)
def list_gym_logs(
    session_id: str = Path(alias="sessionId"),
    # 外部参数名 round（不遮蔽内置 round()，靠 alias 映射到 round_index）
    round_index: int | None = Query(default=None, ge=0, alias="round"),
    limit: int = Query(default=200, ge=1, le=1000),
    # 只取这一行之后的，从早到晚（增量轮询用）；不给就取最新的 limit 行
    after_id: int | None = Query(default=None, ge=1, alias="afterId"),
    # 只取这一行之前的（往前翻页用）
    before_id: int | None = Query(default=None, ge=1, alias="beforeId"),
    owner_token: str = Depends(require_owner_token),
    db: Session = Depends(get_session),
) -> GymStepLogPage:
    # 归属校验：会话还在时越权是 404；会话已销毁的（评测 run 跑完就销毁）
    # 凭审计行上的 owner 过滤，轨迹仍然读得到
    gym_service.ensure_logs_readable(session_id, owner_token)
    if after_id is not None and before_id is not None:
        raise ApiError(
            status_code=422,
            code="gym_invalid_request",
            message="afterId 与 beforeId 不能同时给：一次只往一头翻。",
        )
    page = gym_audit.list_logs(
        db,
        owner_token,
        session_id,
        round_index=round_index,
        limit=limit,
        after_id=after_id,
        before_id=before_id,
    )
    # 列表不带快照：每行的快照 500 字节上下，三百步就是一大包，轮询时白传。
    # 要回看某一步，界面按 id 单取带快照的那一行
    return GymStepLogPage(
        items=[gym_audit.log_item(row) for row in page.rows],
        total=page.total,
        has_older=page.has_older,
        has_newer=page.has_newer,
    )


@router.get(
    "/sessions/{sessionId}/logs/{logId}",
    response_model=GymStepLogItem,
    summary="取一条审计行，带这一步之后的快照",
)
def get_gym_log(
    session_id: str = Path(alias="sessionId"),
    log_id: int = Path(alias="logId", ge=1),
    owner_token: str = Depends(require_owner_token),
    db: Session = Depends(get_session),
) -> GymStepLogItem:
    gym_service.ensure_logs_readable(session_id, owner_token)
    row = gym_audit.get_log(db, owner_token, session_id, log_id)
    # 不是这个 owner 的这个会话的行，与不存在同样回 404
    if row is None:
        raise ApiError(
            status_code=404,
            code="gym_log_not_found",
            message="这一条审计记录不存在",
        )
    return gym_audit.log_item(row, with_snapshot=True)


@router.delete(
    "/sessions/{sessionId}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="销毁会话",
)
async def delete_gym_session(
    session_id: str = Path(alias="sessionId"),
    owner_token: str = Depends(require_owner_token),
) -> None:
    await gym_service.delete_session(session_id, owner_token)
