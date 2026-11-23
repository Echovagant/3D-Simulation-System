"""Agent 评测台（批量评测任务化）的 HTTP 接口。

四个端点：

* ``POST /api/gym/evaluations``               提交 → 202 + jobId
* ``GET  /api/gym/evaluations/{jobId}``       任务状态（queued/running/succeeded/failed/canceled）
* ``GET  /api/gym/evaluations/{jobId}/results`` 全部运行明细 + 汇总
* ``POST /api/gym/evaluations/{jobId}/cancel``  软取消（幂等）

全部吃 ``X-Owner-Token``；越权与不存在同样回 404。队列不通时提交返回 503
``gym_evaluation_queue_unavailable``——不假装排队成功。
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Path, status
from sqlalchemy.orm import Session

from app.db import get_session
from app.errors import ApiError
from app.models import GymEvaluationJob
from app.routers.llm import require_owner_token
from app.schemas import (
    GymEvaluationAccepted,
    GymEvaluationCancelResponse,
    GymEvaluationCreateRequest,
    GymEvaluationResultsResponse,
    GymEvaluationRun,
    GymEvaluationStatus,
    GymEvaluationSummary,
)
from app.services import gym_evaluation_service as svc
from app.services import key_vault

router = APIRouter(prefix="/gym/evaluations", tags=["gym-evaluations"])


def _to_status(job: GymEvaluationJob) -> GymEvaluationStatus:
    return GymEvaluationStatus(
        job_id=job.job_id,
        status=job.status,
        total=job.total,
        done=job.done,
        error=job.error,
        label=job.label,
        created_at=job.created_at,
    )


@router.post(
    "",
    response_model=GymEvaluationAccepted,
    status_code=status.HTTP_202_ACCEPTED,
    summary="提交一次批量评测",
)
async def create_gym_evaluation(
    payload: GymEvaluationCreateRequest,
    owner_token: str = Depends(require_owner_token),
    session: Session = Depends(get_session),
) -> GymEvaluationAccepted:
    """校验 → 落库 → 排队。

    * 策略去重后计算总运行数；超过 64 直接 422（说明实际次数）。
    * 选了 LLM 策略就必须给 ``llm`` 配置，且该 owner 至少托管一把 Key。
    * 并发越界不拒绝，按 1..4 夹取（与前端同一口径）。
    """
    policies = list(dict.fromkeys(payload.policies))
    total = len(payload.suite.tasks) * len(policies)
    if total > svc.MAX_RUNS:
        raise ApiError(
            status_code=422,
            code="gym_evaluation_invalid_request",
            message=(
                f"单次评测最多跑 {svc.MAX_RUNS} 次（任务数 × 策略数），"
                f"本次请求会跑 {total} 次；请减少任务或策略"
            ),
        )

    if "llm" in policies:
        if payload.llm is None:
            raise ApiError(
                status_code=422,
                code="gym_evaluation_invalid_request",
                message="选了 LLM 策略就必须给 llm 配置（decisionInterval 等）",
            )
        if not key_vault.list_keys(session, owner_token):
            raise ApiError(
                status_code=422,
                code="gym_evaluation_llm_key_missing",
                message="LLM 策略需要先托管一把厂商 Key（POST /api/llm/keys）",
            )

    concurrency = svc.resolve_concurrency(payload.concurrency)
    request = payload.model_dump(by_alias=True)
    request["policies"] = policies
    request["concurrency"] = concurrency

    job_id = uuid.uuid4().hex
    job = svc.create_job(
        session,
        job_id=job_id,
        owner_token=owner_token,
        label=payload.label,
        request=request,
        total=total,
    )

    try:
        await svc.enqueue(job.job_id)
    except ApiError:
        # 队列不通：任务留在库里并标成 failed，如实告诉调用方
        svc.mark_finished(session, job.job_id, svc.JOB_FAILED, "队列不可用")
        raise

    return GymEvaluationAccepted(job_id=job.job_id)


@router.get(
    "/{jobId}",
    response_model=GymEvaluationStatus,
    response_model_exclude_none=True,
    summary="读取一个评测任务的状态",
)
def get_gym_evaluation(
    job_id: str = Path(alias="jobId"),
    owner_token: str = Depends(require_owner_token),
    session: Session = Depends(get_session),
) -> GymEvaluationStatus:
    return _to_status(svc.get_job(session, job_id, owner_token))


@router.get(
    "/{jobId}/results",
    response_model=GymEvaluationResultsResponse,
    response_model_exclude_none=True,
    summary="读取一个评测任务的全部结果",
)
def get_gym_evaluation_results(
    job_id: str = Path(alias="jobId"),
    owner_token: str = Depends(require_owner_token),
    session: Session = Depends(get_session),
) -> GymEvaluationResultsResponse:
    job = svc.get_job(session, job_id, owner_token)
    rows = svc.list_results(session, job_id)
    payloads = svc.result_payloads(job, rows)
    summary = svc.summarize(payloads, svc.result_policies(job))
    return GymEvaluationResultsResponse(
        runs=[GymEvaluationRun.model_validate(payload) for payload in payloads],
        summary=GymEvaluationSummary.model_validate(summary),
    )


@router.post(
    "/{jobId}/cancel",
    response_model=GymEvaluationCancelResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="取消一个评测任务",
)
def cancel_gym_evaluation(
    job_id: str = Path(alias="jobId"),
    owner_token: str = Depends(require_owner_token),
    session: Session = Depends(get_session),
) -> GymEvaluationCancelResponse:
    """幂等：已结束的任务原样返回当前状态。"""
    job = svc.get_job(session, job_id, owner_token)
    job = svc.request_cancel(session, job)
    return GymEvaluationCancelResponse(job_id=job.job_id, status=job.status)
