"""Agent 评测台的 HTTP 接口、任务状态机与 worker 流转。

**不碰真 Redis**：队列用替身（FakePool）。worker 直接调用
``run_gym_evaluation``，与批量仿真测试同一套做法。
"""

import asyncio

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.db import SessionLocal
from app.services import gym_evaluation_service as svc
from app.services import gym_llm_policy, gym_service, key_vault, llm_proxy
from app.workers import gym_evaluation as worker
from app.workers.gym_evaluation import run_gym_evaluation

OWNER = "gym-eval-owner"
OTHER_OWNER = "gym-eval-other"

SCENE = {
    "id": "ge1",
    "name": "评测场景",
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


class FakePool:
    """ARQ 连接池的替身。"""

    def __init__(self) -> None:
        self.enqueued: list[tuple[str, tuple[object, ...], dict[str, object]]] = []
        self.closed = False

    async def enqueue_job(self, function, *args, **kwargs):  # noqa: ANN001, ANN002, ANN003
        self.enqueued.append((function, args, kwargs))
        return "fake-job-id"

    async def aclose(self) -> None:
        self.closed = True


@pytest.fixture(autouse=True)
def _clear_gym_sessions():
    """Gym 会话是进程级内存态，别的测试文件会留下会话（上限 32）。

    评测 worker 要建会话，这里每个测试前后清空，避免被别处的残留挤爆。
    """
    gym_service._sessions.clear()
    yield
    gym_service._sessions.clear()


@pytest.fixture(autouse=True)
def fake_queue(monkeypatch: pytest.MonkeyPatch) -> FakePool:
    """整个文件默认不连真 Redis：提交接口一律排进内存里的替身队列。

    不设成自动生效时，只要有一条用例忘了带这个夹具，任务就会被真的排进
    本机开发用的队列，等真实 worker 一启动就捡去空跑。要测「排队失败」的
    用例在自己的函数体里再覆盖 create_pool。
    """

    pool = FakePool()

    async def _create_pool(settings_, **kwargs):  # noqa: ANN001, ANN003
        return pool

    monkeypatch.setattr(svc, "create_pool", _create_pool)
    return pool


def _task(
    task_id: str = "t1",
    *,
    target: tuple[float, float] = (5.0, 0.0),
    max_steps: int = 2,
) -> dict[str, object]:
    return {
        "id": task_id,
        "name": f"任务 {task_id}",
        "scene": SCENE,
        "target": {"x": target[0], "z": target[1]},
        "maxSteps": max_steps,
    }


def _payload(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "label": "评测冒烟",
        "suite": {"id": "suite-1", "name": "套件", "tasks": [_task()]},
        "policies": ["constant", "proportional"],
        "concurrency": 1,
    }
    payload.update(overrides)
    return payload


def _submit(client: TestClient, **overrides: object) -> dict[str, object]:
    response = client.post(
        "/api/gym/evaluations", json=_payload(**overrides), headers={"X-Owner-Token": OWNER}
    )
    assert response.status_code == 202, response.text
    return response.json()


def _get_status(client: TestClient, job_id: str, owner: str = OWNER) -> dict[str, object]:
    response = client.get(f"/api/gym/evaluations/{job_id}", headers={"X-Owner-Token": owner})
    assert response.status_code == 200, response.text
    return response.json()


# --------------------------------------------------------------------------
# 提交与校验
# --------------------------------------------------------------------------


def test_submit_returns_202_and_enqueues(client: TestClient, fake_queue: FakePool):
    body = _submit(client)

    assert body["jobId"]
    assert fake_queue.enqueued[0][0] == "run_gym_evaluation"
    assert fake_queue.enqueued[0][1] == (body["jobId"],)
    assert fake_queue.closed is True


def test_submitted_job_is_queued_with_total(client: TestClient, fake_queue: FakePool):
    job_id = _submit(client)["jobId"]

    body = _get_status(client, job_id)
    assert body["status"] == "queued"
    assert body["total"] == 2
    assert body["done"] == 0
    assert body["label"] == "评测冒烟"
    assert "createdAt" in body


def test_duplicate_policies_are_deduplicated(client: TestClient, fake_queue: FakePool):
    job_id = _submit(client, policies=["constant", "constant"])["jobId"]
    assert _get_status(client, job_id)["total"] == 1


def test_concurrency_is_clamped_to_one_through_four(client: TestClient, fake_queue: FakePool):
    high = _submit(client, concurrency=99)["jobId"]
    low = _submit(client, concurrency=0)["jobId"]

    with SessionLocal() as db:
        assert svc.get_job_any(db, high).request_json["concurrency"] == 4
        assert svc.get_job_any(db, low).request_json["concurrency"] == 1


def test_too_many_runs_are_rejected(client: TestClient, fake_queue: FakePool):
    tasks = [_task(f"t{index}") for index in range(33)]

    response = client.post(
        "/api/gym/evaluations",
        json=_payload(suite={"id": "big", "name": "大套件", "tasks": tasks}),
        headers={"X-Owner-Token": OWNER},
    )
    assert response.status_code == 422
    body = response.json()
    assert body["error"]["code"] == "gym_evaluation_invalid_request"
    assert "66" in body["error"]["message"]


def test_empty_tasks_are_rejected(client: TestClient, fake_queue: FakePool):
    response = client.post(
        "/api/gym/evaluations",
        json=_payload(suite={"id": "empty", "name": "空套件", "tasks": []}),
        headers={"X-Owner-Token": OWNER},
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_unknown_policy_is_rejected(client: TestClient, fake_queue: FakePool):
    response = client.post(
        "/api/gym/evaluations",
        json=_payload(policies=["random"]),
        headers={"X-Owner-Token": OWNER},
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_llm_policy_requires_llm_config(client: TestClient, fake_queue: FakePool):
    response = client.post(
        "/api/gym/evaluations",
        json=_payload(policies=["llm"]),
        headers={"X-Owner-Token": OWNER},
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "gym_evaluation_invalid_request"


def test_llm_policy_requires_hosted_key(client: TestClient, fake_queue: FakePool):
    response = client.post(
        "/api/gym/evaluations",
        json=_payload(policies=["llm"], llm={"decisionInterval": 5}),
        headers={"X-Owner-Token": OWNER},
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "gym_evaluation_llm_key_missing"


def test_llm_policy_with_hosted_key_is_accepted(
    client: TestClient, fake_queue: FakePool, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(settings, "llm_key_master_key", "unit-test-master-key")
    with SessionLocal() as db:
        key_vault.store_key(db, OWNER, "minimax", "sk-api-unit-test")

    job_id = _submit(client, policies=["llm"], llm={"decisionInterval": 5})["jobId"]
    assert _get_status(client, job_id)["status"] == "queued"


def test_queue_unavailable_returns_503(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    async def _boom(settings_, **kwargs):  # noqa: ANN001, ANN003
        raise ConnectionError("redis 连不上")

    monkeypatch.setattr(svc, "create_pool", _boom)

    response = client.post(
        "/api/gym/evaluations", json=_payload(), headers={"X-Owner-Token": OWNER}
    )
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "gym_evaluation_queue_unavailable"


def test_failed_enqueue_marks_the_job_failed(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    async def _boom(settings_, **kwargs):  # noqa: ANN001, ANN003
        raise ConnectionError("redis 连不上")

    monkeypatch.setattr(svc, "create_pool", _boom)

    client.post("/api/gym/evaluations", json=_payload(), headers={"X-Owner-Token": OWNER})

    with SessionLocal() as db:
        rows = list(db.query(svc.GymEvaluationJob).all())
    assert len(rows) == 1
    assert rows[0].status == "failed"
    assert rows[0].error


# --------------------------------------------------------------------------
# 查询、结果与归属隔离
# --------------------------------------------------------------------------


def test_unknown_job_returns_404(client: TestClient):
    response = client.get("/api/gym/evaluations/nope", headers={"X-Owner-Token": OWNER})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "gym_evaluation_not_found"


def test_cross_owner_access_is_404(client: TestClient, fake_queue: FakePool):
    job_id = _submit(client)["jobId"]

    assert (
        client.get(
            f"/api/gym/evaluations/{job_id}", headers={"X-Owner-Token": OTHER_OWNER}
        ).status_code
        == 404
    )
    assert (
        client.get(
            f"/api/gym/evaluations/{job_id}/results",
            headers={"X-Owner-Token": OTHER_OWNER},
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/gym/evaluations/{job_id}/cancel",
            headers={"X-Owner-Token": OTHER_OWNER},
        ).status_code
        == 404
    )


def test_results_are_empty_before_the_job_runs(client: TestClient, fake_queue: FakePool):
    job_id = _submit(client)["jobId"]

    body = client.get(
        f"/api/gym/evaluations/{job_id}/results", headers={"X-Owner-Token": OWNER}
    ).json()
    assert body["runs"] == []
    assert body["summary"]["totalRuns"] == 0
    # 策略即使 0 次运行也要列出来
    assert [item["policyId"] for item in body["summary"]["byPolicy"]] == [
        "constant",
        "proportional",
    ]


def test_missing_owner_token_is_401(client: TestClient):
    assert client.post("/api/gym/evaluations", json=_payload()).status_code == 401
    assert client.get("/api/gym/evaluations/x").status_code == 401


# --------------------------------------------------------------------------
# 取消
# --------------------------------------------------------------------------


def test_cancel_sets_canceled_and_is_idempotent(client: TestClient, fake_queue: FakePool):
    job_id = _submit(client)["jobId"]

    first = client.post(f"/api/gym/evaluations/{job_id}/cancel", headers={"X-Owner-Token": OWNER})
    assert first.status_code == 202
    assert first.json() == {"jobId": job_id, "status": "canceled"}

    second = client.post(f"/api/gym/evaluations/{job_id}/cancel", headers={"X-Owner-Token": OWNER})
    assert second.status_code == 202
    assert second.json()["status"] == "canceled"
    assert _get_status(client, job_id)["status"] == "canceled"


def test_cancel_does_not_overwrite_a_finished_job(client: TestClient, fake_queue: FakePool):
    job_id = _submit(client)["jobId"]
    with SessionLocal() as db:
        svc.mark_finished(db, job_id, svc.JOB_SUCCEEDED)

    response = client.post(
        f"/api/gym/evaluations/{job_id}/cancel", headers={"X-Owner-Token": OWNER}
    )
    assert response.status_code == 202
    assert response.json()["status"] == "succeeded"


# --------------------------------------------------------------------------
# worker 流转
# --------------------------------------------------------------------------


def test_worker_runs_every_task_policy_pair(client: TestClient, fake_queue: FakePool):
    payload = _payload(
        suite={
            "id": "suite-2",
            "name": "两任务",
            "tasks": [
                _task("t1", target=(5.0, 0.0), max_steps=2),
                _task("t2", target=(0.0, 0.0), max_steps=2),
            ],
        },
        policies=["constant", "proportional"],
        concurrency=1,
    )
    job_id = client.post(
        "/api/gym/evaluations", json=payload, headers={"X-Owner-Token": OWNER}
    ).json()["jobId"]

    asyncio.run(run_gym_evaluation({}, job_id))

    status = _get_status(client, job_id)
    assert status["status"] == "succeeded"
    assert status["done"] == status["total"] == 4

    body = client.get(
        f"/api/gym/evaluations/{job_id}/results", headers={"X-Owner-Token": OWNER}
    ).json()
    assert len(body["runs"]) == 4
    # 结果按输入顺序（任务优先）落位
    assert [(run["taskId"], run["policyId"]) for run in body["runs"]] == [
        ("t1", "constant"),
        ("t1", "proportional"),
        ("t2", "constant"),
        ("t2", "proportional"),
    ]
    # 目标在出生点的任务：0 步即成功
    assert body["runs"][2]["steps"] == 0
    assert body["runs"][2]["success"] is True
    assert body["summary"]["totalRuns"] == 4
    assert body["summary"]["successes"] == 2
    assert body["summary"]["byPolicy"][0]["runs"] == 2


def test_worker_results_carry_session_id_and_their_trail_is_readable(
    client: TestClient, fake_queue: FakePool
):
    """run 结果带 sessionId；会话跑完即销毁，但凭它还能读到逐步轨迹。"""
    job_id = client.post(
        "/api/gym/evaluations",
        json=_payload(
            suite={
                "id": "suite-trail",
                "name": "轨迹",
                "tasks": [_task("t1", target=(5.0, 0.0), max_steps=3)],
            },
            policies=["constant"],
            concurrency=1,
        ),
        headers={"X-Owner-Token": OWNER},
    ).json()["jobId"]

    asyncio.run(run_gym_evaluation({}, job_id))

    body = client.get(
        f"/api/gym/evaluations/{job_id}/results", headers={"X-Owner-Token": OWNER}
    ).json()
    (run,) = body["runs"]
    assert isinstance(run["sessionId"], str) and run["sessionId"]
    # 会话已经销毁（列表里没有），轨迹仍然读得到，步数与审计行一一对应
    sessions = client.get("/api/gym/sessions", headers={"X-Owner-Token": OWNER}).json()
    assert all(item["sessionId"] != run["sessionId"] for item in sessions)
    trail = client.get(
        f"/api/gym/sessions/{run['sessionId']}/logs", headers={"X-Owner-Token": OWNER}
    )
    assert trail.status_code == 200
    assert len(trail.json()["items"]) == run["steps"]


def test_worker_records_where_each_rule_step_came_from(client: TestClient, fake_queue: FakePool):
    """规则策略的每一步都记来源：策略 id 与任务号随行落库，快照与步号对得上。"""
    job_id = client.post(
        "/api/gym/evaluations",
        json=_payload(
            suite={
                "id": "suite-rule",
                "name": "规则留档",
                "tasks": [_task("t1", target=(5.0, 0.0), max_steps=3)],
            },
            policies=["constant"],
            concurrency=1,
        ),
        headers={"X-Owner-Token": OWNER},
    ).json()["jobId"]

    asyncio.run(run_gym_evaluation({}, job_id))

    body = client.get(
        f"/api/gym/evaluations/{job_id}/results", headers={"X-Owner-Token": OWNER}
    ).json()
    (run,) = body["runs"]
    trail = client.get(
        f"/api/gym/sessions/{run['sessionId']}/logs", headers={"X-Owner-Token": OWNER}
    ).json()["items"]
    assert len(trail) == run["steps"] == 3
    for index, row in enumerate(trail):
        assert row["source"] == "rule"
        assert row["sourceMeta"] == {"policyId": "constant", "jobId": job_id}
        # 列表不带快照：这一步之后的场地按 id 单取
        snapshot = client.get(
            f"/api/gym/sessions/{run['sessionId']}/logs/{row['id']}",
            headers={"X-Owner-Token": OWNER},
        ).json()["snapshot"]
        assert snapshot["step"] == index + 1
        assert snapshot["agent"]["uuid"] == row["agentUuid"]
        assert row["agentPosition"] == snapshot["agent"]["position"]


def test_worker_records_model_prompt_and_reuse_on_llm_steps(
    client: TestClient, fake_queue: FakePool, monkeypatch: pytest.MonkeyPatch
):
    """LLM 策略的审计行：问模型的那一步带模型、提示词版本、token、原话与是否收窄；
    沿用上一次决策的步如实标 reused，不带这一步没有的用量。"""
    monkeypatch.setattr(settings, "llm_key_master_key", "unit-test-master-key")
    with SessionLocal() as db:
        key_vault.store_key(db, OWNER, "minimax", "sk-api-unit-test")

    async def fake_invoke(messages, max_tokens):  # noqa: ANN001, ANN202
        return gym_llm_policy.LlmInvokeResult(
            content='{"forceX": 40, "forceZ": 0}',
            prompt_tokens=31,
            completion_tokens=7,
            provider_id="minimax",
            model="stub-model",
        )

    monkeypatch.setattr(worker, "_make_invoke", lambda owner_token, llm_config: fake_invoke)
    job_id = client.post(
        "/api/gym/evaluations",
        json=_payload(
            suite={
                "id": "suite-llm",
                "name": "模型留档",
                "tasks": [_task("t1", target=(5.0, 0.0), max_steps=6)],
            },
            policies=["llm"],
            llm={"decisionInterval": 5},
            concurrency=1,
        ),
        headers={"X-Owner-Token": OWNER},
    ).json()["jobId"]

    asyncio.run(run_gym_evaluation({}, job_id))

    body = client.get(
        f"/api/gym/evaluations/{job_id}/results", headers={"X-Owner-Token": OWNER}
    ).json()
    (run,) = body["runs"]
    assert run["success"] is False  # 6 步走不到 5 米外的目标：没报错，只是没到
    trail = client.get(
        f"/api/gym/sessions/{run['sessionId']}/logs", headers={"X-Owner-Token": OWNER}
    ).json()["items"]
    assert len(trail) == run["steps"] == 6

    asked, reused = trail[0]["sourceMeta"], trail[1]["sourceMeta"]
    assert asked == {
        "policyId": "llm",
        "jobId": job_id,
        "promptVersion": gym_llm_policy.PROMPT_VERSION,
        "usedLlm": True,
        "fallback": False,
        "reused": False,
        "providerId": "minimax",
        "model": "stub-model",
        "clamped": True,
        "clampedFrom": {"x": 40.0, "z": 0.0},
        "promptTokens": 31,
        "completionTokens": 7,
        "raw": '{"forceX": 40, "forceZ": 0}',
    }
    assert reused == {
        "policyId": "llm",
        "jobId": job_id,
        "promptVersion": gym_llm_policy.PROMPT_VERSION,
        "usedLlm": False,
        "fallback": False,
        "reused": True,
        "providerId": "minimax",
        "model": "stub-model",
    }
    # 40 N 超过安全线（30 × 0.8 = 24），实际发出去的是收窄之后的力
    assert trail[0]["forceX"] == 24.0


def test_worker_cites_no_model_on_rule_fallback_steps(
    client: TestClient, fake_queue: FakePool, monkeypatch: pytest.MonkeyPatch
):
    """模型一直失败：规则顶上的每一步如实标 fallback，不拿请求里点名的模型充数。"""
    monkeypatch.setattr(settings, "llm_key_master_key", "unit-test-master-key")
    with SessionLocal() as db:
        key_vault.store_key(db, OWNER, "minimax", "sk-api-unit-test")

    async def fake_invoke(messages, max_tokens):  # noqa: ANN001, ANN202
        return gym_llm_policy.LlmInvokeResult(content="", error="模型返回空内容")

    monkeypatch.setattr(worker, "_make_invoke", lambda owner_token, llm_config: fake_invoke)
    job_id = client.post(
        "/api/gym/evaluations",
        json=_payload(
            suite={
                "id": "suite-llm-fallback",
                "name": "规则顶上",
                "tasks": [_task("t1", target=(5.0, 0.0), max_steps=6)],
            },
            policies=["llm"],
            llm={"decisionInterval": 5, "providerId": "minimax", "model": "stub-model"},
            concurrency=1,
        ),
        headers={"X-Owner-Token": OWNER},
    ).json()["jobId"]

    asyncio.run(run_gym_evaluation({}, job_id))

    body = client.get(
        f"/api/gym/evaluations/{job_id}/results", headers={"X-Owner-Token": OWNER}
    ).json()
    (run,) = body["runs"]
    trail = client.get(
        f"/api/gym/sessions/{run['sessionId']}/logs", headers={"X-Owner-Token": OWNER}
    ).json()["items"]
    assert len(trail) == 6
    for row in trail:
        assert row["source"] == "llm"
        meta = row["sourceMeta"]
        # 原有口径不变：规则顶上的步如实标 fallback，不拿请求里点名的模型充数
        assert {
            key: meta[key]
            for key in ("policyId", "jobId", "promptVersion", "usedLlm", "fallback", "reused")
        } == {
            "policyId": "llm",
            "jobId": job_id,
            "promptVersion": gym_llm_policy.PROMPT_VERSION,
            "usedLlm": False,
            "fallback": True,
            "reused": False,
        }
        assert "providerId" not in meta
        assert "model" not in meta
        # 第 3 条新增：这一步为什么没听模型的，写清种类与原话，不再是只有 fallback: true
        assert meta["fallbackReason"]["kind"] == "empty_content"
        assert meta["fallbackReason"]["message"] == "模型返回空内容"
    # 评测结果按运行汇总「原因 × 次数」：6 步都是空回复，不再只有「回落率 100%」
    assert run["fallbackReasons"] == {"empty_content": 6}
    assert run["fallbackRate"] == 1.0

    # 问模型成功的那一步：出网层报不出是哪家应答时，退到请求里点名的那一家
    async def silent_invoke(messages, max_tokens):  # noqa: ANN001, ANN202
        return gym_llm_policy.LlmInvokeResult(content='{"forceX": 1, "forceZ": 0}')

    monkeypatch.setattr(worker, "_make_invoke", lambda owner_token, llm_config: silent_invoke)
    job_id = client.post(
        "/api/gym/evaluations",
        json=_payload(
            suite={
                "id": "suite-llm-silent",
                "name": "出网层不报模型",
                "tasks": [_task("t1", target=(5.0, 0.0), max_steps=1)],
            },
            policies=["llm"],
            llm={"decisionInterval": 5, "providerId": "minimax", "model": "stub-model"},
            concurrency=1,
        ),
        headers={"X-Owner-Token": OWNER},
    ).json()["jobId"]

    asyncio.run(run_gym_evaluation({}, job_id))

    (run,) = client.get(
        f"/api/gym/evaluations/{job_id}/results", headers={"X-Owner-Token": OWNER}
    ).json()["runs"]
    (row,) = client.get(
        f"/api/gym/sessions/{run['sessionId']}/logs", headers={"X-Owner-Token": OWNER}
    ).json()["items"]
    assert row["sourceMeta"]["providerId"] == "minimax"
    assert row["sourceMeta"]["model"] == "stub-model"
    assert row["sourceMeta"]["usedLlm"] is True


def test_worker_ties_each_llm_step_to_its_call_records(
    client: TestClient, fake_queue: FakePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """worker → 托管代理 → 厂商一路走真的（只有厂商是假端点）：
    问成的那一步、模型出错后沿用它上一次的力的那一步，都带着调用记录行号，凭行号查得到。"""
    monkeypatch.setattr(settings, "llm_key_master_key", "unit-test-master-key")
    with SessionLocal() as db:
        key_vault.store_key(db, OWNER, "minimax", "sk-api-unit-test")

    asked = 0

    def vendor(request: httpx.Request) -> httpx.Response:
        nonlocal asked
        asked += 1
        if asked == 1:
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": '{"forceX": 40, "forceZ": 0}'}}],
                    "usage": {"prompt_tokens": 31, "completion_tokens": 7},
                },
            )
        return httpx.Response(503, json={"error": {"message": "boom"}})

    real_complete = llm_proxy.complete

    def complete_through_fake_vendor(session, owner_token, payload, transport=None):  # noqa: ANN001, ANN202
        return real_complete(session, owner_token, payload, httpx.MockTransport(vendor))

    monkeypatch.setattr(llm_proxy, "complete", complete_through_fake_vendor)
    job_id = client.post(
        "/api/gym/evaluations",
        json=_payload(
            suite={
                "id": "suite-call-records",
                "name": "调用记录",
                "tasks": [_task("t1", target=(5.0, 0.0), max_steps=6)],
            },
            policies=["llm"],
            llm={"decisionInterval": 5, "providerId": "minimax"},
            concurrency=1,
        ),
        headers={"X-Owner-Token": OWNER},
    ).json()["jobId"]

    asyncio.run(run_gym_evaluation({}, job_id))

    body = client.get(
        f"/api/gym/evaluations/{job_id}/results", headers={"X-Owner-Token": OWNER}
    ).json()
    (run,) = body["runs"]
    trail = client.get(
        f"/api/gym/sessions/{run['sessionId']}/logs", headers={"X-Owner-Token": OWNER}
    ).json()["items"]
    assert len(trail) == 6
    assert asked == 2

    # 第 0 步问了模型并成功：模型记的是实际应答的那一家
    (asked_id,) = trail[0]["sourceMeta"]["callAuditIds"]
    assert trail[0]["sourceMeta"]["model"] == llm_proxy.find_provider("minimax").model
    # 第 1–4 步沿用，没有新的调用
    assert all("callAuditIds" not in row["sourceMeta"] for row in trail[1:5])
    # 第 5 步又问了一次，厂商 503：沿用它上一次出的力，这一次失败的调用也留得下
    kept = trail[5]["sourceMeta"]
    assert (kept["usedLlm"], kept["fallback"], kept["reused"]) == (False, True, False)
    (failed_id,) = kept["callAuditIds"]
    assert failed_id != asked_id

    records = client.get(
        f"/api/llm/calls?ids={asked_id},{failed_id}", headers={"X-Owner-Token": OWNER}
    ).json()
    assert [
        (item["id"], item["providerId"], item["ok"], item["errorCode"]) for item in records
    ] == [
        (asked_id, "minimax", True, None),
        (failed_id, "minimax", False, "upstream_server_error"),
    ]


def test_worker_survives_and_reports_per_run_errors(client: TestClient, fake_queue: FakePool):
    broken = _task("bad")
    broken["scene"] = {"id": "broken", "objects": []}
    job_id = client.post(
        "/api/gym/evaluations",
        json=_payload(
            suite={"id": "s", "name": "坏场景", "tasks": [broken]},
            policies=["constant"],
        ),
        headers={"X-Owner-Token": OWNER},
    ).json()["jobId"]

    asyncio.run(run_gym_evaluation({}, job_id))

    body = client.get(
        f"/api/gym/evaluations/{job_id}/results", headers={"X-Owner-Token": OWNER}
    ).json()
    assert len(body["runs"]) == 1
    assert body["runs"][0]["success"] is False
    assert body["runs"][0]["error"]
    # 单条 run 失败不影响整批任务结束
    assert _get_status(client, job_id)["status"] == "succeeded"


def test_worker_startup_reaps_running_jobs(client: TestClient) -> None:
    """worker 崩溃/重启后，遗留 running 任务必须收尾，不能永远挂起。"""
    job_id = _submit(client)["jobId"]
    with SessionLocal() as session:
        assert svc.mark_running(session, job_id)

    with SessionLocal() as session:
        assert svc.reap_interrupted_jobs(session) >= 1

    body = _get_status(client, job_id)
    assert body["status"] == "failed"
    assert "worker 重启" in body["error"]


def test_worker_leaves_a_canceled_job_alone(client: TestClient) -> None:
    job_id = _submit(client)["jobId"]
    client.post(f"/api/gym/evaluations/{job_id}/cancel", headers={"X-Owner-Token": OWNER})

    asyncio.run(run_gym_evaluation({}, job_id))

    status = _get_status(client, job_id)
    assert status["status"] == "canceled"
    assert status["done"] == 0
    body = client.get(
        f"/api/gym/evaluations/{job_id}/results", headers={"X-Owner-Token": OWNER}
    ).json()
    # worker 没启动：结果接口按计划补齐 canceled 占位，前端不会看到空表
    assert len(body["runs"]) == 2
    assert all(run["canceled"] is True and run["error"] == "已取消" for run in body["runs"])


def test_worker_records_canceled_runs_when_canceled_midway(
    client: TestClient, fake_queue: FakePool, monkeypatch: pytest.MonkeyPatch
):
    """worker 已经在跑时被取消：在途 run 停止，未开始的 run 记 canceled。"""
    payload = _payload(
        suite={
            "id": "suite-3",
            "name": "三任务",
            "tasks": [_task(f"t{index}") for index in range(3)],
        },
        policies=["constant"],
        concurrency=1,
    )
    job_id = client.post(
        "/api/gym/evaluations", json=payload, headers={"X-Owner-Token": OWNER}
    ).json()["jobId"]

    original = svc.job_is_canceled
    calls = {"count": 0}

    def fake_is_canceled(candidate: str) -> bool:
        calls["count"] += 1
        # 第 3 次查询时模拟别的请求把任务取消了
        if calls["count"] == 3:
            with SessionLocal() as db:
                svc.request_cancel(db, svc.get_job_any(db, candidate))
            return True
        return original(candidate)

    monkeypatch.setattr(svc, "job_is_canceled", fake_is_canceled)

    asyncio.run(run_gym_evaluation({}, job_id))

    assert _get_status(client, job_id)["status"] == "canceled"
    body = client.get(
        f"/api/gym/evaluations/{job_id}/results", headers={"X-Owner-Token": OWNER}
    ).json()
    assert len(body["runs"]) == 3
    # 至少有一条被标成取消（在途或未开始）
    assert any(run.get("canceled") is True for run in body["runs"])
