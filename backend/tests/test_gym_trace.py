"""审计行的留档：动作来源、来源明细、这一步之后的全场快照。

回放与归因都靠这三样——事后要能回答「这一步是谁、用哪版提示词定的，
定的时候场地是什么样，走完之后又变成什么样」。
"""

import hashlib

import pytest
from fastapi.testclient import TestClient

from app.db import SessionLocal
from app.models import GymStepLog
from app.services import gym_llm_policy, gym_service

OWNER = "gym-trace-owner"
OTHER_OWNER = "gym-trace-other"

CUBE = {
    "type": "cube",
    "rotation": {"x": 0, "y": 0, "z": 0},
    "scale": {"x": 1, "y": 1, "z": 1},
    "physics": {
        "type": "dynamic",
        "shape": "cube",
        "halfExtents": {"x": 0.5, "y": 0.5, "z": 0.5},
        "mass": 1,
        "friction": 0.5,
        "restitution": 0.2,
    },
}
SCENE = {
    "id": "trace-1",
    "name": "留档",
    "objects": [
        {"uuid": "a", "name": "甲", "position": {"x": 0, "y": 1, "z": 0}, **CUBE},
        {"uuid": "b", "name": "乙", "position": {"x": 0, "y": 1, "z": 2}, **CUBE},
    ],
}
AGENTS = [
    {"uuid": "a", "target": {"x": 3.0, "z": 0.0}},
    {"uuid": "b", "target": {"x": -3.0, "z": 2.0}},
]


@pytest.fixture
def gym(client: TestClient) -> TestClient:
    client.headers.update({"X-Owner-Token": OWNER})
    return client


@pytest.fixture(autouse=True)
def _clean_sessions():
    """会话是模块级内存态：本文件每个用例前清空，避免撞 32 个上限。"""
    gym_service._sessions.clear()
    yield
    gym_service._sessions.clear()


def _create(gym: TestClient) -> str:
    response = gym.post(
        "/api/gym/sessions", json={"scene": SCENE, "agents": AGENTS, "maxSteps": 300}
    )
    assert response.status_code == 201, response.text
    return str(response.json()["sessionId"])


def _step(gym: TestClient, session_id: str, body: dict) -> object:
    return gym.post(f"/api/gym/sessions/{session_id}/step", json=body)


def _logs(gym: TestClient, session_id: str, owner: str = OWNER) -> list[dict]:
    response = gym.get(f"/api/gym/sessions/{session_id}/logs", headers={"X-Owner-Token": owner})
    assert response.status_code == 200, response.text
    rows: list[dict] = response.json()
    return rows


def test_step_without_source_is_recorded_as_an_external_call(gym: TestClient):
    """没带来源的请求（脚本、外部接入、旧版前端）如实记成外部程序，不猜。"""
    session_id = _create(gym)

    _step(gym, session_id, {"forceX": 3.0, "forceZ": 0.0})

    (row,) = _logs(gym, session_id)
    assert row["source"] == "client"
    assert row["sourceMeta"] is None


def test_source_and_its_detail_are_written_verbatim(gym: TestClient):
    session_id = _create(gym)

    _step(
        gym,
        session_id,
        {
            "forceX": 3.0,
            "forceZ": 0.0,
            "source": {
                "kind": "llm",
                "model": "stub-model",
                "providerId": "minimax",
                "promptVersion": "force-decision@abc123def456",
                "clamped": True,
                "clampedFrom": {"x": 40, "z": 3},
                "promptTokens": 31,
                "completionTokens": 7,
                "raw": '{"forceX": 40, "forceZ": 0}',
                "references": [3, 9],
            },
        },
    )

    (row,) = _logs(gym, session_id)
    assert row["source"] == "llm"
    # 空字段不落库：明细里只有这次真带了的键
    assert row["sourceMeta"] == {
        "model": "stub-model",
        "providerId": "minimax",
        "promptVersion": "force-decision@abc123def456",
        "clamped": True,
        "clampedFrom": {"x": 40, "z": 3},
        "promptTokens": 31,
        "completionTokens": 7,
        "raw": '{"forceX": 40, "forceZ": 0}',
        "references": [3, 9],
    }


def test_unknown_source_kind_is_rejected_at_the_boundary(gym: TestClient):
    session_id = _create(gym)

    response = _step(gym, session_id, {"forceX": 3.0, "forceZ": 0.0, "source": {"kind": "guess"}})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"
    assert _logs(gym, session_id) == []


def test_call_record_ids_are_written_verbatim(gym: TestClient):
    """走托管通道的来源带调用记录行号：原样落库、原样读回。"""
    session_id = _create(gym)

    _step(
        gym,
        session_id,
        {
            "forceX": 3.0,
            "forceZ": 0.0,
            "source": {"kind": "llm", "model": "stub-model", "callAuditIds": [12, 13]},
        },
    )

    (row,) = _logs(gym, session_id)
    assert row["sourceMeta"] == {"model": "stub-model", "callAuditIds": [12, 13]}


@pytest.mark.parametrize(
    "call_audit_ids",
    [[0], [-1], [1.5], [None], list(range(1, 18)), "abc", "12"],
)
def test_call_record_ids_must_be_1_to_16_row_numbers(gym: TestClient, call_audit_ids: object):
    """行号是正整数，一步最多对应 16 次尝试；不是这个形状的在边界就拒，物理不推进。"""
    session_id = _create(gym)

    response = _step(
        gym,
        session_id,
        {
            "forceX": 3.0,
            "forceZ": 0.0,
            "source": {"kind": "llm", "callAuditIds": call_audit_ids},
        },
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"
    assert _logs(gym, session_id) == []


def test_snapshot_is_the_world_right_after_the_step(gym: TestClient):
    """快照与这一步响应里的观测是同一个场地，数值取 4 位小数。"""
    session_id = _create(gym)

    body = _step(gym, session_id, {"forceX": 6.0, "forceZ": 0.0}).json()

    (row,) = _logs(gym, session_id)
    snapshot = row["snapshot"]
    assert snapshot["step"] == 1
    assert snapshot["maxSteps"] == 300
    assert {item["uuid"] for item in snapshot["objects"]} == {"a", "b"}
    assert [agent["uuid"] for agent in snapshot["agents"]] == ["a", "b"]
    moved = body["observation"]["agent"]["position"]["x"]
    assert moved > 0
    assert snapshot["agent"]["position"]["x"] == round(moved, 4)
    assert snapshot["distance"] == round(body["observation"]["distance"], 4)


def test_rejected_step_keeps_its_source_and_the_unchanged_world(gym: TestClient):
    """被拒的力也留档：物理没动，快照就是被拒那一刻的场地。"""
    session_id = _create(gym)
    _step(gym, session_id, {"forceX": 6.0, "forceZ": 0.0})
    (before,) = _logs(gym, session_id)

    response = _step(
        gym,
        session_id,
        {"forceX": 999.0, "forceZ": 0.0, "source": {"kind": "manual", "policyId": "preset"}},
    )

    assert response.status_code == 422
    _, rejected = _logs(gym, session_id)
    assert rejected["applied"] is False
    assert rejected["errorCode"] == "gym_force_out_of_range"
    assert rejected["source"] == "manual"
    assert rejected["sourceMeta"] == {"policyId": "preset"}
    assert rejected["snapshot"] == before["snapshot"]
    assert rejected["snapshot"]["step"] == 1


def test_batch_actions_share_one_source_and_one_snapshot(gym: TestClient):
    session_id = _create(gym)

    _step(
        gym,
        session_id,
        {
            "actions": [
                {"agentUuid": "a", "forceX": 4.0, "forceZ": 0.0},
                {"agentUuid": "b", "forceX": -4.0, "forceZ": 0.0},
            ],
            "source": {"kind": "rule", "policyId": "proportional"},
        },
    )

    rows = _logs(gym, session_id)
    assert [row["agentUuid"] for row in rows] == ["a", "b"]
    assert {row["stepIndex"] for row in rows} == {0}
    assert {row["source"] for row in rows} == {"rule"}
    assert {row["sourceMeta"]["policyId"] for row in rows} == {"proportional"}
    assert rows[0]["snapshot"] == rows[1]["snapshot"]


def test_rows_written_before_the_columns_existed_read_back_empty(gym: TestClient):
    """补留档之前写的行：三个字段都是空的，接口不编造来源。"""
    with SessionLocal() as db:
        db.add(
            GymStepLog(
                owner_token=OWNER,
                session_id="gone-session",
                agent_uuid="a",
                round_index=0,
                step_index=0,
                force_x=1.0,
                force_z=0.0,
                force_limit=30.0,
                applied=True,
                latency_ms=1,
            )
        )
        db.commit()

    (row,) = _logs(gym, "gone-session")

    assert row["source"] is None
    assert row["sourceMeta"] is None
    assert row["snapshot"] is None
    # 归属照旧：别的 owner 一行都拿不到
    assert _logs(gym, "gone-session", OTHER_OWNER) == []


def test_prompt_version_is_the_hash_of_the_prompt_text():
    """提示词版本跟着正文走：改了提示词，版本自己就变了。"""
    expected = hashlib.sha256(
        gym_llm_policy.FORCE_DECISION_SYSTEM_PROMPT.encode("utf-8")
    ).hexdigest()[:12]

    assert gym_llm_policy.PROMPT_VERSION == f"force-decision@{expected}"
    assert len(gym_llm_policy.PROMPT_VERSION) <= 64


def test_normalize_source_drops_empty_detail_and_falls_back_to_client():
    assert gym_service._normalize_source(None) == ("client", None)
    assert gym_service._normalize_source({"kind": "manual"}) == ("manual", None)
    assert gym_service._normalize_source({"kind": "manual", "model": None}) == ("manual", None)
    assert gym_service._normalize_source({"kind": "sideways", "model": "x"}) == (
        "client",
        {"model": "x"},
    )
