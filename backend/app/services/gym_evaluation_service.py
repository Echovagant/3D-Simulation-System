"""Agent 评测台的落库、排队与汇总。

这一层做四件事：

1. **任务落库**：``gym_evaluation_jobs`` 记任务状态，``gym_evaluation_runs``
   记每次「任务 × 策略」的明细。
2. **排队**：推进独立的 ``gym-eval:queue``（ARQ worker 取出来跑）——
   与批量仿真分队列，长评测不会堵住仿真。
3. **进度**：``done`` 用 SQL 自增，多个 run 并发完成也不会把计数写回旧值。
4. **汇总**：口径与前端 ``src/services/gym/evaluate.ts`` 逐字段一致，
   成功率分母是全部运行（含失败），平均值只统计无错误的运行。

**队列不通就诚实报错**：Redis 连不上时提交返回 503
``gym_evaluation_queue_unavailable``，不假装排队成功。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from arq.connections import RedisSettings, create_pool
from redis.exceptions import RedisError
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.db import SessionLocal
from app.errors import ApiError
from app.models import GymEvaluationJob, GymEvaluationRun, utcnow
from app.services import simulation_service

# 任务状态机：queued -> running -> succeeded | failed | canceled
JOB_QUEUED = "queued"
JOB_RUNNING = "running"
JOB_SUCCEEDED = "succeeded"
JOB_FAILED = "failed"
JOB_CANCELED = "canceled"

TERMINAL_STATUSES = frozenset({JOB_SUCCEEDED, JOB_FAILED, JOB_CANCELED})

# ARQ worker 里注册的函数名。API 端与 worker 必须一致。
WORKER_FUNCTION = "run_gym_evaluation"

# 独立队列：长评测不堵批量仿真
QUEUE_NAME = "gym-eval:queue"

QUEUE_UNAVAILABLE = "gym_evaluation_queue_unavailable"

# 总运行数 = 任务数 × 策略数（去重后）
MAX_RUNS = 64
# 有界并发 1..4（SQLite 写锁下 4 已是保守边界）
MAX_CONCURRENCY = 4
DEFAULT_CONCURRENCY = 1


def redis_settings() -> RedisSettings:
    """队列用的 Redis 连接参数（复用仿真队列的地址与超时）。"""
    return simulation_service.redis_settings()


def resolve_concurrency(value: int | None) -> int:
    """把并发收敛到 1..4 的整数；非法值回落默认 1。"""
    if value is None:
        return DEFAULT_CONCURRENCY
    return min(MAX_CONCURRENCY, max(1, int(value)))


def total_runs(request: Mapping[str, Any]) -> int:
    """去重后的策略数 × 任务数。"""
    tasks = request.get("suite", {}).get("tasks") or []
    policies = list(dict.fromkeys(request.get("policies") or []))
    return len(tasks) * len(policies)


def build_plan(request: Mapping[str, Any]) -> list[tuple[int, Mapping[str, Any], str]]:
    """「任务 × 策略」展开成运行计划，顺序是任务优先、策略次之（与前端一致）。"""
    policies = list(dict.fromkeys(request.get("policies") or []))
    plan: list[tuple[int, Mapping[str, Any], str]] = []
    index = 0
    for task in request.get("suite", {}).get("tasks") or []:
        for policy in policies:
            plan.append((index, task, policy))
            index += 1
    return plan


def create_job(
    session: Session,
    *,
    job_id: str,
    owner_token: str,
    label: str | None,
    request: Mapping[str, Any],
    total: int,
) -> GymEvaluationJob:
    now = utcnow()
    job = GymEvaluationJob(
        job_id=job_id,
        owner_token=owner_token,
        status=JOB_QUEUED,
        label=label,
        total=total,
        done=0,
        error=None,
        request_json=dict(request),
        created_at=now,
        updated_at=now,
    )
    session.add(job)
    session.commit()
    session.refresh(job)
    return job


def get_job(session: Session, job_id: str, owner_token: str) -> GymEvaluationJob:
    """按 owner 取任务。越权与不存在同样回 404——不泄露任务存在性。"""
    job = session.get(GymEvaluationJob, job_id)
    if job is None or job.owner_token != owner_token:
        raise ApiError(
            status_code=404,
            code="gym_evaluation_not_found",
            message=f"评测任务不存在：{job_id}",
        )
    return job


def get_job_any(session: Session, job_id: str) -> GymEvaluationJob | None:
    """worker 用：按 id 取，不校验 owner。"""
    return session.get(GymEvaluationJob, job_id)


def record_run(
    session: Session,
    job_id: str,
    run_index: int,
    payload: Mapping[str, Any],
) -> None:
    """落一条 run 明细，并原子地把 done 加一（并发完成也不会写回旧值）。"""
    session.add(
        GymEvaluationRun(
            job_id=job_id,
            run_index=run_index,
            payload_json=dict(payload),
            created_at=utcnow(),
        )
    )
    session.execute(
        update(GymEvaluationJob)
        .where(GymEvaluationJob.job_id == job_id)
        .values(done=GymEvaluationJob.done + 1, updated_at=utcnow())
    )
    session.commit()


def list_results(session: Session, job_id: str) -> list[GymEvaluationRun]:
    stmt = (
        select(GymEvaluationRun)
        .where(GymEvaluationRun.job_id == job_id)
        .order_by(GymEvaluationRun.run_index.asc())
    )
    return list(session.scalars(stmt).all())


def mark_running(session: Session, job_id: str) -> bool:
    """queued -> running。返回 False 表示任务已经不是 queued（可能被取消了）。"""
    result = session.execute(
        update(GymEvaluationJob)
        .where(
            GymEvaluationJob.job_id == job_id,
            GymEvaluationJob.status == JOB_QUEUED,
        )
        .values(status=JOB_RUNNING, updated_at=utcnow())
    )
    session.commit()
    return bool(getattr(result, "rowcount", 0))


def mark_finished(session: Session, job_id: str, status: str, error: str | None = None) -> None:
    """写终态；**不覆盖 canceled**——取消是用户的决定，不能被「跑完了」改写。"""
    session.execute(
        update(GymEvaluationJob)
        .where(
            GymEvaluationJob.job_id == job_id,
            GymEvaluationJob.status.in_((JOB_QUEUED, JOB_RUNNING)),
        )
        .values(status=status, error=error, updated_at=utcnow())
    )
    session.commit()


def reap_interrupted_jobs(session: Session) -> int:
    """worker 启动时把上次进程遗留的 running 任务标成 failed。

    Gym 会话是进程内存态：进程崩溃/重启后，正在跑的会话已经不存在，
    任务会永远停在 running。启动清理让前端至少能拿到终态并重新提交；
    未开始的排队任务在 Redis 里，重启后会继续。
    """
    result = session.execute(
        update(GymEvaluationJob)
        .where(GymEvaluationJob.status == JOB_RUNNING)
        .values(
            status=JOB_FAILED,
            error="worker 重启，任务中断，请重新提交",
            updated_at=utcnow(),
        )
    )
    session.commit()
    return int(getattr(result, "rowcount", 0) or 0)


def request_cancel(session: Session, job: GymEvaluationJob) -> GymEvaluationJob:
    """软取消：只改状态，worker 在每一步前查到这个状态就停。幂等。"""
    if job.status in TERMINAL_STATUSES:
        return job
    session.execute(
        update(GymEvaluationJob)
        .where(
            GymEvaluationJob.job_id == job.job_id,
            GymEvaluationJob.status.in_((JOB_QUEUED, JOB_RUNNING)),
        )
        .values(status=JOB_CANCELED, updated_at=utcnow())
    )
    session.commit()
    session.refresh(job)
    return job


def job_is_canceled(job_id: str) -> bool:
    """worker 的轻量查询：只取状态一列，用短会话读，避免身份图缓存旧值。"""
    with SessionLocal() as session:
        status = session.scalar(
            select(GymEvaluationJob.status).where(GymEvaluationJob.job_id == job_id)
        )
    return status == JOB_CANCELED


async def enqueue(job_id: str) -> None:
    """把任务推进 ``gym-eval:queue``。

    Redis 连不上 → 503 ``gym_evaluation_queue_unavailable``，不假装排队成功。
    """
    pool = None
    try:
        pool = await create_pool(redis_settings(), default_queue_name=QUEUE_NAME)
        await pool.enqueue_job(WORKER_FUNCTION, job_id, _queue_name=QUEUE_NAME)
    except (RedisError, OSError) as exc:
        raise ApiError(
            status_code=503,
            code=QUEUE_UNAVAILABLE,
            message=f"评测队列不可用：{exc}",
        ) from exc
    finally:
        if pool is not None:
            await pool.aclose()


def _average(values: Sequence[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def _has_llm_metrics(run: Mapping[str, Any]) -> bool:
    value = run.get("llmCalls")
    return isinstance(value, int) and not isinstance(value, bool)


def summarize_policy(policy_id: str, runs: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """按策略汇总，口径与 ``summarizePolicy`` 一致。"""
    own = [run for run in runs if run.get("policyId") == policy_id]
    healthy = [run for run in own if not run.get("error")]
    successes = sum(1 for run in own if run.get("success"))
    llm_healthy = [run for run in healthy if _has_llm_metrics(run)]

    return {
        "policyId": policy_id,
        "runs": len(own),
        "successes": successes,
        "successRate": successes / len(own) if own else 0.0,
        "avgSteps": _average([float(run.get("steps", 0)) for run in healthy]),
        "avgReward": _average([float(run.get("totalReward", 0)) for run in healthy]),
        "avgLatencyMs": _average([float(run.get("wallClockMs", 0)) for run in healthy]),
        "llmRuns": len(llm_healthy),
        "avgLlmCalls": _average([float(run.get("llmCalls", 0)) for run in llm_healthy]),
        "avgPromptTokens": _average([float(run.get("promptTokens", 0)) for run in llm_healthy]),
        "avgCompletionTokens": _average(
            [float(run.get("completionTokens", 0)) for run in llm_healthy]
        ),
        "avgFallbackRate": _average([float(run.get("fallbackRate", 0)) for run in llm_healthy]),
    }


def summarize(runs: Sequence[Mapping[str, Any]], policies: Sequence[str] = ()) -> dict[str, Any]:
    """汇总明细。

    成功率分母是全部运行（失败也是「没成功」）；平均步数 / reward / 耗时
    只统计没有 error 的运行。``policies`` 里列出的策略即使 0 次运行也会出现。
    """
    policy_ids = list(dict.fromkeys([*policies, *(str(run.get("policyId")) for run in runs)]))
    healthy = [run for run in runs if not run.get("error")]
    successes = sum(1 for run in runs if run.get("success"))

    return {
        "totalRuns": len(runs),
        "successes": successes,
        "successRate": successes / len(runs) if runs else 0.0,
        "avgSteps": _average([float(run.get("steps", 0)) for run in healthy]),
        "avgReward": _average([float(run.get("totalReward", 0)) for run in healthy]),
        "avgLatencyMs": _average([float(run.get("wallClockMs", 0)) for run in healthy]),
        "byPolicy": [summarize_policy(policy_id, runs) for policy_id in policy_ids],
    }


def result_policies(job: GymEvaluationJob) -> list[str]:
    """任务请求里去重后的策略顺序。"""
    return list(dict.fromkeys(job.request_json.get("policies") or []))


def canceled_run_payload(task: Mapping[str, Any], policy: str) -> dict[str, Any]:
    """一条「未开始/被取消」的运行占位。

    取消可能发生在队列阶段（worker 还没取到任务），此时库里一条 run 都没有。
    结果接口按运行计划补齐占位，前端仍能看到「哪些行被取消」，而不是空表。
    """
    return {
        "taskId": str(task.get("id", "")),
        "taskName": str(task.get("name", "")),
        "policyId": policy,
        "success": False,
        "steps": 0,
        "totalReward": 0.0,
        "wallClockMs": 0,
        "finalDistance": None,
        "error": "已取消",
        "canceled": True,
    }


def result_payloads(
    job: GymEvaluationJob, rows: Sequence[GymEvaluationRun]
) -> list[dict[str, Any]]:
    """按 run_index 汇总结果；取消的任务补齐未开始的占位行。

    只补「库里没有的索引」，已落库的部分结果原样保留；按索引排序保证前端
    明细顺序与提交时的「任务 × 策略」一致。
    """
    payloads: dict[int, dict[str, Any]] = {
        int(row.run_index): dict(row.payload_json) for row in rows
    }
    if job.status == JOB_CANCELED:
        for index, task, policy in build_plan(job.request_json):
            payloads.setdefault(index, canceled_run_payload(task, policy))
    return [payloads[index] for index in sorted(payloads)]
