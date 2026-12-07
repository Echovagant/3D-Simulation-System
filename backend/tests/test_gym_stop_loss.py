"""路 3 · 停损可配置：goalRadius 与 stallLimit。

stallLimit = 连续多少步没有进展就提前停止（0 = 不启用，跑满 maxSteps）；
goalRadius = 目标半径（缺省与全局 GOAL_RADIUS 一致）。
"""

from __future__ import annotations

import asyncio

import pytest

from app.services import gym_llm_policy, gym_service
from app.workers import gym_evaluation as worker

OWNER = "gym-stop-loss-owner"

SCENE = {
    "id": "stop-1",
    "objects": [
        {
            "uuid": "agent",
            "type": "sphere",
            "position": {"x": 0, "y": 0.5, "z": 0},
            "rotation": {"x": 0, "y": 0, "z": 0},
            "scale": {"x": 1, "y": 1, "z": 1},
            "physics": {"type": "dynamic", "mass": 1},
        }
    ],
}


@pytest.fixture(autouse=True)
def _clean_sessions(db_session):
    """建表（_run_one 会查 gym_evaluation_jobs 判断取消），并清空内存会话。"""
    gym_service._sessions.clear()
    yield
    gym_service._sessions.clear()


def _task(task_id: str, *, max_steps: int = 8, **extra) -> dict:
    return {
        "id": task_id,
        "name": task_id,
        "scene": SCENE,
        "target": {"x": 5.0, "z": 0.0},
        "maxSteps": max_steps,
        **extra,
    }


def test_stall_limit_stops_run_early(monkeypatch: pytest.MonkeyPatch) -> None:
    """力一直是 0（距离不变）：连续 2 步无进展就提前停，不拿 maxSteps 硬耗。"""

    async def zero_invoke(messages, max_tokens):  # noqa: ANN001, ANN202
        return gym_llm_policy.LlmInvokeResult(content='{"forceX": 0, "forceZ": 0}')

    monkeypatch.setattr(worker, "_make_invoke", lambda owner_token, llm_config: zero_invoke)
    payload = asyncio.run(
        worker._run_one(
            "job-stall",
            OWNER,
            _task("t", max_steps=10, stallLimit=2),
            "llm",
            {"providerId": "minimax", "decisionInterval": 1},
        )
    )

    assert payload["stopReason"] == "stall"
    assert payload["steps"] == 2
    assert payload["success"] is False
    assert payload["error"] is None


def test_stall_limit_zero_never_stops_early() -> None:
    """stallLimit = 0（缺省）：不启用停损，跑满 maxSteps。"""
    payload = asyncio.run(
        worker._run_one(
            "job-nostop", OWNER, _task("t", max_steps=3, stallLimit=0), "constant", None
        )
    )
    assert payload["stopReason"] is None
    assert payload["steps"] == 3


def test_goal_radius_is_configurable() -> None:
    """goalRadius 给大：开局就在目标半径里，0 步成功，不再按全局半径硬跑。"""
    payload = asyncio.run(
        worker._run_one(
            "job-radius", OWNER, _task("t", max_steps=5, goalRadius=100.0), "constant", None
        )
    )
    assert payload["steps"] == 0
    assert payload["success"] is True
    assert payload["stopReason"] is None


def test_default_goal_radius_still_uses_global_constant() -> None:
    """缺省 goalRadius 与全局 GOAL_RADIUS 一致：目标在 5m 外，照样要走步。"""
    payload = asyncio.run(
        worker._run_one("job-default", OWNER, _task("t", max_steps=3), "constant", None)
    )
    assert payload["steps"] == 3
    assert payload["success"] is False
