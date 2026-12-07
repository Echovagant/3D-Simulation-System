"""第 6 条：建会话存场地，销毁 / 重启后仍能取回场地回放。

会话是内存态，但场地留在 ``gym_session_scenes``：外部程序建的会话、
后端重启后的会话、评测 run 销毁后的会话，都能凭 sessionId 取回场地。
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.services import gym_scenes, gym_service

OWNER = "gym-scene-owner"
OTHER = "gym-scene-other"

SCENE = {
    "id": "scene-1",
    "name": "回放场地",
    "objects": [
        {
            "uuid": "agent",
            "type": "sphere",
            "name": "小球",
            "position": {"x": 0, "y": 0.5, "z": 0},
            "rotation": {"x": 0, "y": 0, "z": 0},
            "scale": {"x": 1, "y": 1, "z": 1},
            "physics": {"type": "dynamic", "mass": 1},
        }
    ],
}


@pytest.fixture(autouse=True)
def _clean_sessions():
    gym_service._sessions.clear()
    yield
    gym_service._sessions.clear()


def _create(client: TestClient, owner: str = OWNER) -> str:
    response = client.post(
        "/api/gym/sessions",
        json={"scene": SCENE, "target": {"x": 5.0, "z": 1.0}, "maxSteps": 42},
        headers={"X-Owner-Token": owner},
    )
    assert response.status_code == 201, response.text
    return response.json()["sessionId"]


def test_scene_is_stored_with_target_and_geometry(client: TestClient) -> None:
    """建会话后就能取回场地：几何类型、目标点、步数上限都在。"""
    session_id = _create(client)

    response = client.get(f"/api/gym/sessions/{session_id}/scene", headers={"X-Owner-Token": OWNER})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["scene"]["objects"][0]["type"] == "sphere"
    assert body["scene"]["objects"][0]["uuid"] == "agent"
    assert body["target"] == {"x": 5.0, "z": 1.0}
    assert body["maxSteps"] == 42
    assert body["agentUuid"] == "agent"
    assert body["agents"] == [{"uuid": "agent", "target": {"x": 5.0, "z": 1.0}}]


def test_scene_is_readable_after_the_session_is_destroyed(client: TestClient) -> None:
    """会话销毁后（评测 run 的常态）仍能取回场地——回放不依赖内存会话。"""
    session_id = _create(client)
    assert (
        client.delete(
            f"/api/gym/sessions/{session_id}", headers={"X-Owner-Token": OWNER}
        ).status_code
        == 204
    )

    response = client.get(f"/api/gym/sessions/{session_id}/scene", headers={"X-Owner-Token": OWNER})
    assert response.status_code == 200
    assert response.json()["scene"]["id"] == "scene-1"


def test_scene_is_not_readable_by_another_owner(client: TestClient) -> None:
    """越权与不存在同样 404：不能靠猜 sessionId 读到别人的场地。"""
    session_id = _create(client)
    response = client.get(f"/api/gym/sessions/{session_id}/scene", headers={"X-Owner-Token": OTHER})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "gym_session_not_found"

    missing = client.get("/api/gym/sessions/nope/scene", headers={"X-Owner-Token": OWNER})
    assert missing.status_code == 404


def test_multi_agent_targets_are_stored(client: TestClient) -> None:
    """多智能体：每个智能体自己的目标点都留档。"""
    scene = {
        "id": "multi",
        "objects": [
            {
                "uuid": "a",
                "type": "cube",
                "position": {"x": 0, "y": 1, "z": 0},
                "physics": {"type": "dynamic", "mass": 1},
            },
            {
                "uuid": "b",
                "type": "cube",
                "position": {"x": 0, "y": 1, "z": 2},
                "physics": {"type": "dynamic", "mass": 1},
            },
        ],
    }
    response = client.post(
        "/api/gym/sessions",
        json={
            "scene": scene,
            "agents": [
                {"uuid": "a", "target": {"x": 3.0, "z": 0.0}},
                {"uuid": "b", "target": {"x": -3.0, "z": 2.0}},
            ],
        },
        headers={"X-Owner-Token": OWNER},
    )
    assert response.status_code == 201, response.text
    session_id = response.json()["sessionId"]

    body = client.get(
        f"/api/gym/sessions/{session_id}/scene", headers={"X-Owner-Token": OWNER}
    ).json()
    assert body["agents"] == [
        {"uuid": "a", "target": {"x": 3.0, "z": 0.0}},
        {"uuid": "b", "target": {"x": -3.0, "z": 2.0}},
    ]


def test_oversized_scene_is_rejected(client: TestClient) -> None:
    """场景文档超过大小上限就 422，不截断（截断了回放就是错的）。"""
    big = {
        "id": "big",
        "objects": [
            {
                "uuid": f"obj-{index}",
                "type": "cube",
                "position": {"x": index, "y": 1, "z": 0},
                "physics": {"type": "dynamic", "mass": 1},
                "payload": "x" * 4000,
            }
            for index in range(40)
        ],
    }
    response = client.post(
        "/api/gym/sessions", json={"scene": big}, headers={"X-Owner-Token": OWNER}
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "gym_scene_too_large"


def test_scene_size_limit_is_checked_before_writing() -> None:
    """上限判断本身：超过就抛 gym_scene_too_large，不写库。"""
    with pytest.raises(Exception) as excinfo:
        gym_scenes.record_scene(
            None,  # type: ignore[arg-type] —— 超限在写库之前就抛出，不会用到 session
            session_id="s",
            owner_token=OWNER,
            scene={"objects": [], "blob": "x" * (gym_scenes.MAX_SCENE_CHARS + 1)},
            agent_uuid=None,
            target_x=0.0,
            target_z=0.0,
            max_steps=1,
        )
    assert excinfo.value.code == "gym_scene_too_large"
