"""第 4 条：评测 worker 启动不崩——先确认数据库迁移到位。

以前 worker 先于后端启动就崩在 ``no such table: gym_evaluation_jobs``。
现在：表在就直接过；表不在就自己跑迁移（幂等），跑不了就等，等不到给一句可读的话。
"""

from __future__ import annotations

import asyncio
import logging

import pytest
from sqlalchemy import create_engine, inspect, select
from sqlalchemy.orm import sessionmaker

from app.config import settings
from app.models import GymEvaluationJob
from app.workers import gym_evaluation as worker


def test_startup_is_a_noop_when_the_table_is_already_there(monkeypatch: pytest.MonkeyPatch) -> None:
    """表已建好：直接过，不重复跑迁移（Alembic 幂等，但没必要每次启动都跑）。"""
    called = False

    def fake_upgrade() -> None:
        nonlocal called
        called = True

    monkeypatch.setattr(worker, "_evaluation_table_ready", lambda: True)
    monkeypatch.setattr(worker, "upgrade_database", fake_upgrade)

    asyncio.run(worker._ensure_database_ready())
    assert called is False


def test_startup_runs_migration_when_the_table_is_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    """表不在且允许自动迁移：自己把迁移跑到 head（先起 worker 也能正常工作）。"""
    calls = 0

    def fake_upgrade() -> None:
        nonlocal calls
        calls += 1

    monkeypatch.setattr(worker, "_evaluation_table_ready", lambda: False)
    monkeypatch.setattr(worker, "upgrade_database", fake_upgrade)
    monkeypatch.setattr(settings, "auto_migrate", True)
    monkeypatch.setattr(settings, "database_url", "sqlite:///./backend_data/app.db")

    asyncio.run(worker._ensure_database_ready())
    assert calls == 1


def test_startup_waits_instead_of_crashing_when_migration_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """自己跑迁移没成功：不直接崩，改为等表就绪（等不到才给可读的话退出）。"""
    monkeypatch.setattr(worker, "_evaluation_table_ready", lambda: False)

    def broken_upgrade() -> None:
        raise RuntimeError("alembic 配置缺失")

    monkeypatch.setattr(worker, "upgrade_database", broken_upgrade)
    monkeypatch.setattr(settings, "auto_migrate", True)
    monkeypatch.setattr(settings, "database_url", "sqlite:///./backend_data/app.db")
    monkeypatch.setattr(worker, "STARTUP_MIGRATION_WAIT_SECONDS", 0)

    with pytest.raises(SystemExit):
        asyncio.run(worker._ensure_database_ready())


def test_startup_error_is_a_readable_sentence_not_a_traceback(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """等不到表：日志里写清「先起后端」，而不是一段 SQLAlchemy 栈。"""
    monkeypatch.setattr(worker, "_evaluation_table_ready", lambda: False)
    monkeypatch.setattr(settings, "auto_migrate", False)
    monkeypatch.setattr(worker, "STARTUP_MIGRATION_WAIT_SECONDS", 0)

    with caplog.at_level(logging.ERROR):
        with pytest.raises(SystemExit):
            asyncio.run(worker._ensure_database_ready())
    assert "gym_evaluation_jobs" in caplog.text
    assert "先起后端" in caplog.text


def test_startup_migrates_an_empty_database_and_reaps_interrupted_jobs(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """集成：空库上先起 worker → 自己迁移建表 → 启动清理照常工作（不崩）。

    这就是「先起 worker、后起后端」的场景：表不在，worker 自己把迁移跑到 head。
    """
    url = f"sqlite:///{(tmp_path / 'worker-startup.db').as_posix()}"
    engine = create_engine(url, connect_args={"check_same_thread": False})
    session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    monkeypatch.setattr(worker, "engine", engine)
    monkeypatch.setattr(worker, "SessionLocal", session_factory)
    monkeypatch.setattr(settings, "database_url", url)
    monkeypatch.setattr(settings, "auto_migrate", True)
    assert inspect(engine).has_table("gym_evaluation_jobs") is False

    asyncio.run(worker._reap_on_startup({}))

    assert inspect(engine).has_table("gym_evaluation_jobs") is True
    # 启动清理照常工作：上次进程崩溃留下的 running 任务被标成 failed
    with session_factory() as session:
        session.add(
            GymEvaluationJob(
                job_id="interrupted",
                owner_token="owner",
                status="running",
                total=1,
                done=0,
                request_json={},
            )
        )
        session.commit()
    asyncio.run(worker._reap_on_startup({}))
    with session_factory() as session:
        job = session.scalars(
            select(GymEvaluationJob).where(GymEvaluationJob.job_id == "interrupted")
        ).one()
        assert job.status == "failed"
    engine.dispose()
