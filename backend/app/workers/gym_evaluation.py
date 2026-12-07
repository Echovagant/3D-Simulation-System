"""Agent 评测台 worker（ARQ）。

启动：

.. code-block:: bash

    cd backend && uv run arq app.workers.gym_evaluation.WorkerSettings

worker 做的事：**取任务 → 按有界并发跑「任务 × 策略」→ 每条 run 落库**。
每条 run 自己建一个 Gym 会话、自己一个 DB Session，``finally`` 里必删会话；
取消是软取消：每次 run 开始与每一步之前查一次任务状态，看到 canceled 就停。
"""

from __future__ import annotations

import asyncio
import logging
import math
import time
from collections.abc import Mapping, Sequence
from typing import Any

from sqlalchemy import inspect

from app.config import settings
from app.db import SessionLocal, engine
from app.errors import ApiError
from app.migrate import upgrade_database
from app.schemas import LlmCompleteRequest, LlmMessage
from app.services import gym_evaluation_service as evals
from app.services import gym_llm_policy, gym_service, llm_failures, llm_proxy

logger = logging.getLogger(__name__)

GOAL_RADIUS = gym_service.GOAL_RADIUS

# 启动时等数据库迁移到位的上限（秒）：先起 worker、后起后端也能等到表建出来
STARTUP_MIGRATION_WAIT_SECONDS = 30.0


def _evaluation_table_ready() -> bool:
    """评测表建出来了没有。worker 的每一步都依赖它，先确认再往下走。"""
    return inspect(engine).has_table("gym_evaluation_jobs")


async def _ensure_database_ready() -> None:
    """启动时先确认数据库迁移到位，不再一段 traceback 崩在 no such table 上。

    表还没建时：能自己跑迁移就跑一次（Alembic 幂等），否则等后端把表建出来；
    等不到给一句可读的话并退出，而不是甩一段 SQLAlchemy 栈。
    """
    if _evaluation_table_ready():
        return
    if settings.auto_migrate and not settings.database_url.endswith(":memory:"):
        try:
            upgrade_database()
            logger.info("评测 worker：数据库迁移已跑到最新")
            return
        except Exception as exc:  # noqa: BLE001 —— 自己跑不成再等后端，不先崩
            logger.warning("评测 worker 自己跑迁移没成功（%s），改为等表就绪", exc)
    deadline = time.monotonic() + STARTUP_MIGRATION_WAIT_SECONDS
    while time.monotonic() < deadline:
        if _evaluation_table_ready():
            return
        await asyncio.sleep(0.5)
    logger.error(
        "评测 worker 启动失败：数据库里还没有 gym_evaluation_jobs 表。"
        "先起后端（它会自动迁移），或让 worker 也能跑迁移（BACKEND_AUTO_MIGRATE=true）。"
    )
    raise SystemExit("数据库迁移还没到位，评测 worker 退出")


def _llm_step_source(
    decision: gym_llm_policy.LlmForceDecision,
    job_id: str,
    llm_config: Mapping[str, Any] | None,
) -> dict[str, Any]:
    """LLM 策略这一步的来源，原样写进审计行。

    类别一律是 llm：这一步的力要么来自模型，要么是模型这条路线没走通时的回落，
    哪一种由 usedLlm / fallback / reused 如实标出。模型与服务商记实际应答的那一家
    （故障转移时可能不是请求里点名的）；问模型的那一步才带收窄、token 与原话。
    只要问过模型（成败不论），就带这次请求对应的托管调用记录行号。
    回落的那一步额外带 ``fallbackReason``：为什么没听模型的（配额 / Key / 网络 /
    厂商 / 解析……），不再是只有一个 fallback: true 让人猜。
    """
    asked = decision.used_llm
    # 问模型的那一步：出网层报不出是哪家应答时，退到请求里点名的那一家；
    # 被规则顶上的那一步没有模型可写，不拿请求里的模型充数
    requested = llm_config or {}
    return {
        "kind": "llm",
        "policyId": "llm",
        "jobId": job_id,
        "promptVersion": gym_llm_policy.PROMPT_VERSION,
        "usedLlm": asked,
        "fallback": decision.fallback,
        "reused": not asked and not decision.fallback,
        "providerId": decision.provider_id or (requested.get("providerId") if asked else None),
        "model": decision.model or (requested.get("model") if asked else None),
        "clamped": decision.clamped if asked else None,
        "clampedFrom": (
            {"x": decision.original[0], "z": decision.original[1]}
            if asked and decision.original is not None
            else None
        ),
        "promptTokens": decision.prompt_tokens if asked else None,
        "completionTokens": decision.completion_tokens if asked else None,
        "raw": decision.raw if asked else None,
        "callAuditIds": list(decision.audit_ids) or None,
        "fallbackReason": decision.fallback_reason,
    }


def _make_invoke(
    owner_token: str, llm_config: Mapping[str, Any] | None
) -> gym_llm_policy.LlmInvoke:
    """把 ``llm_proxy.complete`` 包成异步出网口。

    ``complete`` 是同步的（内部 httpx.Client），放线程里跑；线程里另开一个
    DB Session，避免与事件循环里的 gym 审计 Session 跨线程共用。

    托管调用失败不往上抛：原因与这次请求写下的调用记录行号一起作为
    「正文为空的出网结果」交回策略层——失败的几次尝试同样对得上调用记录。
    """
    provider_id = (llm_config or {}).get("providerId")
    model = (llm_config or {}).get("model")

    async def invoke(
        messages: Sequence[dict[str, str]], max_tokens: int
    ) -> gym_llm_policy.LlmInvokeResult:
        def call() -> gym_llm_policy.LlmInvokeResult:
            db = SessionLocal()
            try:
                response = llm_proxy.complete(
                    db,
                    owner_token,
                    LlmCompleteRequest(
                        provider_id=provider_id,
                        model=model,
                        messages=[
                            LlmMessage(role=item["role"], content=item["content"])
                            for item in messages
                        ],
                        max_tokens=max_tokens,
                    ),
                )
            except ApiError as error:
                return gym_llm_policy.LlmInvokeResult(
                    content="",
                    error=error.message,
                    audit_ids=llm_proxy.audit_ids_from_error(error),
                    # 出网口把失败种类、厂商状态码与原话一起交回策略层：
                    # 配额 / Key / 网络 / 厂商拒绝不再只是一句「调用失败」
                    failure=llm_failures.failure_from_error(error),
                )
            finally:
                db.close()
            usage = response.usage
            return gym_llm_policy.LlmInvokeResult(
                content=response.content,
                prompt_tokens=(usage.prompt_tokens or 0) if usage else 0,
                completion_tokens=(usage.completion_tokens or 0) if usage else 0,
                provider_id=response.provider_id,
                model=response.model,
                audit_ids=tuple(response.audit_ids),
                finish_reason=response.finish_reason,
            )

        return await asyncio.to_thread(call)

    return invoke


async def _run_one(
    job_id: str,
    owner_token: str,
    task: Mapping[str, Any],
    policy: str,
    llm_config: Mapping[str, Any] | None,
) -> dict[str, Any]:
    """跑一个「任务 × 策略」。会话一定在 finally 里销毁。"""
    started = time.perf_counter()
    task_id = str(task.get("id", ""))
    task_name = str(task.get("name", "未命名任务"))
    max_steps = int(task.get("maxSteps") or 300)
    # 停损可配置：目标半径（默认与全局 GOAL_RADIUS 一致）与
    # 「连续多少步没有进展就提前停止」（0 = 不启用，跑满 maxSteps）
    goal_radius = float(task.get("goalRadius") or GOAL_RADIUS)
    stall_limit = int(task.get("stallLimit") or 0)
    best_distance = math.inf
    stale_steps = 0
    stop_reason: str | None = None
    target = task.get("target") or {}
    target_x = float(target.get("x", 0.0))
    target_z = float(target.get("z", 0.0))

    steps = 0
    total_reward = 0.0
    final_distance = math.inf
    success = False
    error: str | None = None
    canceled = False
    last_step: dict[str, Any] | None = None
    state = gym_llm_policy.create_policy_state() if policy == "llm" else None
    # 每一次回落的原因 × 次数（kind → 次数），随 run 落库：
    # 评测汇总不再只有「回落率 100%」，看得出每一次是为什么
    fallback_reasons: dict[str, int] = {}

    db = SessionLocal()
    session_id = ""
    try:
        if policy == "llm" and llm_config is None:
            raise ApiError(
                status_code=422,
                code="gym_evaluation_llm_missing",
                message="LLM 策略未配置评测通道（只支持后端托管模式）",
            )

        if evals.job_is_canceled(job_id):
            canceled = True
            error = "已取消"
        else:
            session = gym_service.create_session(
                task.get("scene") or {},
                task.get("params") or None,
                owner_token=owner_token,
                agent_uuid=None,
                target_x=target_x,
                target_z=target_z,
                max_steps=max_steps,
            )
            session_id = session.session_id
            force_limit = float(gym_service.params_payload(session).get("forceLimit") or 0.0)
            observation = gym_service.observe(session)
            terminated = bool(session.terminated)
            truncated = bool(session.truncated)
            final_distance = float(observation.get("distance", math.inf))
            # 停损的基线就是开局距离：从第一步起，「没有更小」就算无进展，
            # 而不是先把第一步白送成「有进展」
            best_distance = final_distance
            invoke = _make_invoke(owner_token, llm_config) if policy == "llm" else None

            while (
                not terminated
                and not truncated
                and steps < max_steps
                and final_distance > goal_radius
            ):
                if evals.job_is_canceled(job_id):
                    canceled = True
                    error = "已取消"
                    break
                if not isinstance(observation.get("agent"), Mapping):
                    error = "观测里没有智能体，无法计算推力"
                    break

                if policy == "llm" and state is not None and invoke is not None:
                    decision = await gym_llm_policy.decide_llm_force(
                        observation=observation,
                        force_limit=force_limit,
                        step=steps,
                        max_steps=max_steps,
                        last_step=last_step,
                        config=gym_llm_policy.LlmPolicyConfig(
                            decision_interval=int((llm_config or {}).get("decisionInterval") or 5),
                            max_calls_per_run=gym_llm_policy.LLM_POLICY_DEFAULT_MAX_CALLS,
                            provider_id=(llm_config or {}).get("providerId"),
                            model=(llm_config or {}).get("model"),
                        ),
                        state=state,
                        invoke=invoke,
                    )
                    state = decision.state
                    if decision.fallback and decision.fallback_reason is not None:
                        kind = str(decision.fallback_reason.get("kind") or "unknown")
                        fallback_reasons[kind] = fallback_reasons.get(kind, 0) + 1
                    force_x, force_z = decision.action
                    # 决策期间被取消：不再把这一步送出去，直接清理
                    if evals.job_is_canceled(job_id):
                        canceled = True
                        error = "已取消"
                        break
                    step_source = _llm_step_source(decision, job_id, llm_config)
                else:
                    force_x, force_z = gym_llm_policy.compute_rule_force(
                        policy, observation, force_limit
                    )
                    step_source = {"kind": "rule", "policyId": policy, "jobId": job_id}

                stepped = await gym_service.step(
                    db, session_id, force_x, force_z, owner_token, source=step_source
                )
                steps += 1
                total_reward += float(stepped.get("reward", 0.0))
                last_step = {
                    "reward": float(stepped.get("reward", 0.0)),
                    "terminated": bool(stepped.get("terminated", False)),
                    "truncated": bool(stepped.get("truncated", False)),
                }
                observation = stepped.get("observation", {})
                final_distance = float(observation.get("distance", final_distance))
                terminated = bool(stepped.get("terminated", False))
                truncated = bool(stepped.get("truncated", False))

                # 停损：距离没有比历史最小值再小 1mm 就算没有进展，
                # 连续 stallLimit 步无进展就提前停，不拿 maxSteps 硬耗
                if final_distance < best_distance - 1e-3:
                    best_distance = final_distance
                    stale_steps = 0
                else:
                    stale_steps += 1
                if stall_limit > 0 and stale_steps >= stall_limit:
                    stop_reason = "stall"
                    break

            success = error is None and final_distance <= goal_radius
    except ApiError as exc:
        error = exc.message
    except Exception as exc:  # noqa: BLE001 —— 单条 run 的失败只记在这一行
        logger.exception("评测 run 失败：%s / %s / %s", job_id, task_id, policy)
        error = str(exc) or exc.__class__.__name__
    finally:
        if session_id:
            try:
                await gym_service.delete_session(session_id, owner_token)
            except ApiError as exc:  # noqa: BLE001 —— 清理失败不推翻已有结果，但要留痕
                if not error:
                    error = f"会话清理失败：{exc.message}"
            except Exception as exc:  # noqa: BLE001
                if not error:
                    error = f"会话清理失败：{exc}"
        db.close()

    payload: dict[str, Any] = {
        "taskId": task_id,
        "taskName": task_name,
        "policyId": policy,
        "success": success,
        "steps": steps,
        "totalReward": total_reward,
        "wallClockMs": int((time.perf_counter() - started) * 1000),
        "finalDistance": final_distance if math.isfinite(final_distance) else None,
        "error": error,
        # 提前停止的原因（stall = 连续无进展）；跑满或自然结束的 run 为 None
        "stopReason": stop_reason,
        # 会话在 finally 里已经销毁，但审计行还在：凭这个 id 能回看这一 run 的逐步轨迹
        "sessionId": session_id or None,
    }
    if state is not None:
        # LLM 指标整组出现（规则策略不带），与前端「有没有 llmCalls」的判别一致
        payload.update(
            llmCalls=state.llm_calls,
            promptTokens=state.prompt_tokens,
            completionTokens=state.completion_tokens,
            fallbackSteps=state.fallback_steps,
            fallbackRate=(state.fallback_steps / steps) if steps > 0 else 0.0,
            fallbackReasons=dict(fallback_reasons),
            clampedActions=state.clamped_actions,
            budgetExhausted=state.budget_exhausted,
            degradedAtStep=state.degraded_at_step,
        )
    if canceled:
        payload["canceled"] = True
    return payload


async def run_gym_evaluation(ctx: dict[str, Any], job_id: str) -> None:
    """跑一个批量评测任务。

    状态流转：``queued → running → succeeded | failed``；取消由 API 直接置
    ``canceled``，这里既不会覆盖它，也会在每一步前读到它。
    """
    session = SessionLocal()
    try:
        job = evals.get_job_any(session, job_id)
        if job is None:
            logger.warning("评测任务不存在：%s", job_id)
            return
        # 已经取消 / 已被别的 worker 领走：直接退出，不改状态
        if not evals.mark_running(session, job_id):
            return

        request = dict(job.request_json or {})
        owner_token = job.owner_token
        plan = evals.build_plan(request)
        concurrency = evals.resolve_concurrency(request.get("concurrency"))
        llm_config = request.get("llm")

        semaphore = asyncio.Semaphore(concurrency)

        async def worker(index: int, task: Mapping[str, Any], policy: str) -> None:
            async with semaphore:
                payload = await _run_one(job_id, owner_token, task, policy, llm_config)
                db = SessionLocal()
                try:
                    evals.record_run(db, job_id, index, payload)
                finally:
                    db.close()

        await asyncio.gather(*(worker(index, task, policy) for index, task, policy in plan))
        evals.mark_finished(session, job_id, evals.JOB_SUCCEEDED)
    except Exception as exc:  # noqa: BLE001 —— 失败原因要写进库里
        logger.exception("评测任务失败：%s", job_id)
        try:
            evals.mark_finished(session, job_id, evals.JOB_FAILED, str(exc))
        except Exception:  # noqa: BLE001
            logger.exception("写入任务失败状态失败：%s", job_id)
    finally:
        session.close()


async def _reap_on_startup(ctx: dict[str, Any]) -> None:
    """启动清理：上次进程崩溃留下的 running 任务标 failed。

    先做迁移保障：以前 worker 先于后端启动就直接崩在
    ``no such table: gym_evaluation_jobs``，一段 traceback 什么也没说清。
    """
    await _ensure_database_ready()
    session = SessionLocal()
    try:
        count = evals.reap_interrupted_jobs(session)
        if count:
            logger.warning("worker 启动：%s 个中断任务已标记 failed", count)
    except Exception:  # noqa: BLE001
        logger.exception("worker 启动中断任务清理失败")
    finally:
        session.close()


class WorkerSettings:
    """ARQ worker 配置。入口：``uv run arq app.workers.gym_evaluation.WorkerSettings``。"""

    functions = [run_gym_evaluation]
    redis_settings = evals.redis_settings()
    queue_name = evals.QUEUE_NAME
    # 一次只跑一个评测任务：任务内已有有界并发，再叠一层只会互相抢。
    max_jobs = 1
    # 评测可能是分钟级（LLM 每 N 步一次），给足 1 小时。
    job_timeout = 3600
    keep_result = 3600
    # 进程重启后把上一次的 running 任务收尾，避免前端永远轮询 running
    on_startup = _reap_on_startup
