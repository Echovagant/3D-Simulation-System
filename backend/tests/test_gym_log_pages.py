"""审计日志的翻页：默认取最新的一头、往前翻、增量取，以及总数与两头还有没有。

会话默认 300 步、上限 10000 步；列表以前是「按步号升序取前 200 条、没有游标」，
第 201 步之后界面永远看不到。这里直接往库里写行，把三条取法与总数都钉住。
"""

import pytest
from fastapi.testclient import TestClient

from app.db import SessionLocal
from app.models import GymStepLog

OWNER = "gym-pages-owner"
OTHER_OWNER = "gym-pages-other"
SESSION = "pages-session"
PAGE = 200  # 后端默认页大小（gym_audit.AUDIT_PAGE_SIZE）


@pytest.fixture
def gym(client: TestClient) -> TestClient:
    client.headers.update({"X-Owner-Token": OWNER})
    return client


def _snapshot(step: int) -> dict:
    position = {"x": float(step), "y": 0.5, "z": 0.0}
    agent = {"uuid": "a", "position": position, "velocity": {"x": 0.0, "y": 0.0, "z": 0.0}}
    return {
        "agent": agent,
        "agents": [{**agent, "target": {"x": 5.0, "z": 0.0}, "distance": 1.0, "done": False}],
        "objects": [agent],
        "target": {"x": 5.0, "z": 0.0},
        "step": step + 1,
        "maxSteps": 300,
        "distance": 1.0,
    }


def _write(
    session_id: str,
    owner: str,
    *,
    rounds: list[tuple[int, int]],
    settled: bool = True,
) -> None:
    """按写入先后的顺序落 ``rounds`` 里指定的行：``(回合号, 这回合写几步)``。"""
    with SessionLocal() as db:
        for round_index, steps in rounds:
            for step_index in range(steps):
                db.add(
                    GymStepLog(
                        owner_token=owner,
                        session_id=session_id,
                        agent_uuid="a",
                        round_index=round_index,
                        step_index=step_index,
                        force_x=1.0,
                        force_z=0.0,
                        force_limit=30.0,
                        applied=True,
                        distance=1.0 if settled else None,
                        reward=0.0 if settled else None,
                        latency_ms=1,
                        source="manual",
                        snapshot=_snapshot(step_index) if settled else None,
                    )
                )
        db.commit()


def _page(gym: TestClient, session_id: str = SESSION, query: str = "") -> dict:
    response = gym.get(f"/api/gym/sessions/{session_id}/logs{query}")
    assert response.status_code == 200, response.text
    page: dict = response.json()
    return page


@pytest.fixture
def four_hundred_fifty_rows(gym: TestClient) -> list[int]:
    """两个回合：第一回合 300 步、重置后第二回合 150 步，共 450 行（id 1–450）。"""
    _write(SESSION, OWNER, rounds=[(0, 300), (1, 150)])
    return list(range(1, 451))


def test_default_returns_the_newest_page_not_the_oldest(gym: TestClient, four_hundred_fifty_rows):
    """不给游标取的是最新的 200 行：第一回合的最后一步（S299）在里面，第二回合也接得上。"""
    page = _page(gym)

    rows = page["items"]
    assert [row["id"] for row in rows] == list(range(251, 451))
    assert (rows[0]["roundIndex"], rows[0]["stepIndex"]) == (0, 250)
    assert (rows[-1]["roundIndex"], rows[-1]["stepIndex"]) == (1, 149)
    assert 299 in [row["stepIndex"] for row in rows]
    assert (page["total"], page["hasOlder"], page["hasNewer"]) == (450, True, False)


def test_before_id_pages_backwards_without_gaps_or_repeats(
    gym: TestClient, four_hundred_fifty_rows
):
    """从最新的一头一页页往前翻：翻完正好是全部 450 行，不重不漏。"""
    page = _page(gym)
    collected: list[int] = []
    sizes: list[int] = []
    while True:
        rows = page["items"]
        assert [row["id"] for row in rows] == sorted(row["id"] for row in rows)
        assert page["hasNewer"] is False
        assert page["total"] == 450
        collected.extend(row["id"] for row in rows)
        sizes.append(len(rows))
        if not page["hasOlder"]:
            break
        page = _page(gym, query=f"?beforeId={rows[0]['id']}")

    assert sizes == [PAGE, PAGE, 50]
    # 每页内部从早到晚，页与页之间从新到旧：拼起来正好是全部 450 行
    expected = (
        four_hundred_fifty_rows[250:]
        + four_hundred_fifty_rows[50:250]
        + four_hundred_fifty_rows[:50]
    )
    assert collected == expected
    assert len(set(collected)) == 450


def test_after_id_fetches_only_newer_rows(gym: TestClient, four_hundred_fifty_rows):
    """增量轮询：只取游标之后的行；一次取不完时 hasNewer 说还有。"""
    page = _page(gym, query=f"?afterId={450 - 10}")
    assert [row["id"] for row in page["items"]] == list(range(441, 451))
    assert (page["total"], page["hasOlder"], page["hasNewer"]) == (450, False, False)

    page = _page(gym, query=f"?afterId={PAGE}&limit=50")
    assert [row["id"] for row in page["items"]] == list(range(PAGE + 1, PAGE + 51))
    assert (page["hasOlder"], page["hasNewer"]) == (False, True)

    # 游标已经在最新：没有新行，总数照旧报整个范围的
    page = _page(gym, query="?afterId=450")
    assert page == {"items": [], "total": 450, "hasOlder": False, "hasNewer": False}


def test_rows_come_in_write_order_even_across_rounds(gym: TestClient):
    """重置回合后步号从头数：按写入先后排，第二回合的开头排在第一回合的结尾之后。"""
    _write(SESSION, OWNER, rounds=[(0, 3), (1, 2)])

    page = _page(gym, query="?limit=3")

    assert [(row["roundIndex"], row["stepIndex"]) for row in page["items"]] == [
        (0, 2),
        (1, 0),
        (1, 1),
    ]
    assert (page["total"], page["hasOlder"]) == (5, True)


def test_round_scope_counts_only_that_round(gym: TestClient, four_hundred_fifty_rows):
    second = _page(gym, query="?round=1")
    assert second["total"] == 150
    assert [row["id"] for row in second["items"]] == list(range(301, 451))
    assert (second["hasOlder"], second["hasNewer"]) == (False, False)

    first = _page(gym, query="?round=0")
    assert first["total"] == 300
    assert [row["id"] for row in first["items"]] == list(range(101, 301))
    assert (first["hasOlder"], first["hasNewer"]) == (True, False)


def test_other_sessions_and_owners_stay_out_of_scope(gym: TestClient, four_hundred_fifty_rows):
    _write("another-session", OWNER, rounds=[(0, 5)])
    _write(SESSION, OTHER_OWNER, rounds=[(0, 7)])

    page = _page(gym)
    assert page["total"] == 450
    assert [row["id"] for row in page["items"]] == list(range(251, 451))
    assert {row["sessionId"] for row in page["items"]} == {SESSION}

    # 同一个会话 id 下别人的行：别人自己读得到，我这边一行都不算
    stranger = gym.get(f"/api/gym/sessions/{SESSION}/logs", headers={"X-Owner-Token": OTHER_OWNER})
    assert stranger.status_code == 200
    assert stranger.json()["total"] == 7
    assert len(stranger.json()["items"]) == 7


def test_list_rows_never_carry_snapshots(gym: TestClient, four_hundred_fifty_rows):
    """列表不带快照；每行给的是「有没有快照」和这一步之后智能体在哪。"""
    rows = _page(gym)["items"]
    assert all(row["snapshot"] is None for row in rows)
    assert all(row["hasSnapshot"] is True for row in rows)
    for row in rows:
        assert row["agentPosition"] == {"x": float(row["stepIndex"]), "y": 0.5, "z": 0.0}


def test_a_row_still_being_written_reports_no_snapshot_yet(gym: TestClient):
    """一步的行分两次提交写完：刚落库、还没回写距离与快照的行如实说「还没有快照」。"""
    _write(SESSION, OWNER, rounds=[(0, 2)], settled=False)

    rows = _page(gym)["items"]
    assert len(rows) == 2
    for row in rows:
        assert row["applied"] is True
        assert row["distance"] is None
        assert row["hasSnapshot"] is False
        assert row["agentPosition"] is None


def test_two_cursors_at_once_is_rejected(gym: TestClient, four_hundred_fifty_rows):
    response = gym.get(f"/api/gym/sessions/{SESSION}/logs?afterId=1&beforeId=2")
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "gym_invalid_request"
    assert gym.get(f"/api/gym/sessions/{SESSION}/logs?afterId=0").status_code == 422
    assert gym.get(f"/api/gym/sessions/{SESSION}/logs?beforeId=-1").status_code == 422
