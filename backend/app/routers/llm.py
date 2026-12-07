"""LLM 托管的 HTTP 接口。

所有端点都吃一个头：**X-Owner-Token**。它是「软身份」——不是密码学意义上的
认证，只是配额、审计与密钥库的归属键。
"""

from __future__ import annotations

import httpx
from fastapi import APIRouter, Depends, Header, Path, Query, status
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_session
from app.errors import ApiError
from app.models import LlmCallAudit
from app.schemas import (
    LlmCallRecord,
    LlmCompleteRequest,
    LlmCompletionResponse,
    LlmKeyCreated,
    LlmKeyStatus,
    LlmKeyUpsertRequest,
    LlmQuotaStatus,
)
from app.services import key_vault, llm_audit, llm_proxy

router = APIRouter(prefix="/llm", tags=["llm"])

_OWNER_TOKEN_MAX = 128
# 一次最多查多少条调用记录（一步动作对应不了这么多，够用了）
_CALL_IDS_MAX = 50
# 行号是库里的自增主键（64 位整数）
_CALL_ID_MAX = 2**63 - 1


def require_owner_token(
    x_owner_token: str | None = Header(default=None, alias="X-Owner-Token"),
) -> str:
    """取软身份。

    缺失就是 401 owner_token_required——没有它就分不出配额与密钥归谁。
    """
    token = (x_owner_token or "").strip()
    if not token:
        raise ApiError(
            status_code=status.HTTP_401_UNAUTHORIZED,
            code="owner_token_required",
            message="缺少 X-Owner-Token",
        )
    if len(token) > _OWNER_TOKEN_MAX:
        raise ApiError(
            status_code=422,
            code="llm_invalid_request",
            message="X-Owner-Token 过长",
        )
    return token


@router.get("/keys", response_model=list[LlmKeyStatus], summary="查各厂商密钥配没配")
def list_keys(
    owner_token: str = Depends(require_owner_token),
    session: Session = Depends(get_session),
) -> list[LlmKeyStatus]:
    """只回「配没配」——绝不回 key、密文、盐或口令。

    额外回一个 ``workerLocked``：这把 Key 是口令加密的，后端任务进程没有口令，
    解不开（worker 调 complete 时不会带 passphrase）。这是「配了 Key 但后端评测
    照样回落」的最常见原因，弹窗要在提交前说清。
    """
    rows = {row.provider_id: row for row in key_vault.list_keys(session, owner_token)}
    return [
        LlmKeyStatus(
            provider_id=provider.id,
            configured=provider.id in rows,
            updated_at=rows[provider.id].updated_at if provider.id in rows else None,
            worker_locked=(
                provider.id in rows and rows[provider.id].kdf == key_vault.KDF_ARGON2ID
            ),
        )
        for provider in llm_proxy.PROVIDERS
    ]


@router.post(
    "/keys",
    response_model=LlmKeyCreated,
    status_code=status.HTTP_201_CREATED,
    summary="托管一把厂商密钥",
)
def upsert_key(
    payload: LlmKeyUpsertRequest,
    owner_token: str = Depends(require_owner_token),
    session: Session = Depends(get_session),
) -> LlmKeyCreated:
    """托管（或覆盖）一把厂商密钥。

    服务端只存密文。明文 key 这一行之后就再也不出现。
    """
    if llm_proxy.find_provider(payload.provider_id) is None:
        raise ApiError(
            status_code=422,
            code="llm_invalid_request",
            message=f"不认识的 providerId：{payload.provider_id}",
        )
    # 凭证类型当场核对：贴错类型的 key 存进去，只会在调用时返回一个
    # 指不到真正原因上的错（401 像 key 错了，「模型不存在」像模型名错了）。
    mismatch = llm_proxy.key_prefix_mismatch(payload.provider_id, payload.api_key)
    if mismatch:
        raise ApiError(
            status_code=422,
            code="llm_key_kind_mismatch",
            message=mismatch,
        )
    row = key_vault.store_key(
        session,
        owner_token,
        payload.provider_id,
        payload.api_key,
        payload.passphrase,
    )
    return LlmKeyCreated(provider_id=row.provider_id, configured=True)


@router.delete(
    "/keys/{providerId}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删掉一把托管密钥",
)
def delete_key(
    provider_id: str = Path(alias="providerId"),
    owner_token: str = Depends(require_owner_token),
    session: Session = Depends(get_session),
) -> None:
    if not key_vault.delete_key(session, owner_token, provider_id):
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="llm_key_missing",
            message=f"没有托管 key：{provider_id}",
        )


@router.post("/complete", response_model=LlmCompletionResponse, summary="托管调用")
def complete(
    payload: LlmCompleteRequest,
    owner_token: str = Depends(require_owner_token),
    session: Session = Depends(get_session),
    transport: httpx.BaseTransport | None = Depends(llm_proxy.get_transport),
) -> LlmCompletionResponse:
    """归一化的调用：前端只说「要什么」，三家协议全在后端。"""
    return llm_proxy.complete(session, owner_token, payload, transport)


def _call_record(row: LlmCallAudit) -> LlmCallRecord:
    return LlmCallRecord(
        id=row.id,
        ts=row.ts,
        provider_id=row.provider_id,
        model=row.model,
        ok=row.ok,
        latency_ms=row.latency_ms,
        prompt_tokens=row.prompt_tokens,
        completion_tokens=row.completion_tokens,
        error_code=row.error_code,
        provider_status_code=row.provider_status_code,
        provider_message=row.provider_message,
        failure_kind=row.failure_kind,
        attempt_no=row.attempt_no,
    )


@router.get(
    "/calls", response_model=list[LlmCallRecord], summary="按编号取托管调用记录（只回自己的）"
)
def list_calls(
    ids: str = Query(min_length=1, max_length=512),
    owner_token: str = Depends(require_owner_token),
    session: Session = Depends(get_session),
) -> list[LlmCallRecord]:
    """审计行上记着调用编号，凭它回看这一步对应哪几次对厂商的尝试。

    ``ids`` 是逗号分隔的行号，按传入的先后回；不是这个 owner 的行号与不存在的
    行号同样不回——越权不能靠猜行号。不回任何密钥、请求正文或厂商原文。
    """
    wanted: list[int] = []
    for part in ids.split(","):
        part = part.strip()
        # isdecimal 而不是 isdigit：上标之类的字符 isdigit 为真，int 却会抛异常
        if not part.isdecimal():
            raise ApiError(
                status_code=422,
                code="llm_invalid_request",
                message="ids 要是逗号分隔的正整数行号",
            )
        number = int(part)
        # 行号是库里的自增主键：超出 64 位整数范围的不是行号，真拿去查数据库会溢出
        if number < 1 or number > _CALL_ID_MAX:
            raise ApiError(
                status_code=422,
                code="llm_invalid_request",
                message="ids 要是逗号分隔的正整数行号",
            )
        wanted.append(number)
    if len(wanted) > _CALL_IDS_MAX:
        raise ApiError(
            status_code=422,
            code="llm_invalid_request",
            message=f"一次最多查 {_CALL_IDS_MAX} 条调用记录",
        )
    rows = llm_audit.calls_by_ids(session, owner_token, wanted)
    return [_call_record(row) for row in rows]


@router.get("/quota", response_model=LlmQuotaStatus, summary="查今天的托管额度")
def quota(
    owner_token: str = Depends(require_owner_token),
    session: Session = Depends(get_session),
) -> LlmQuotaStatus:
    limit = settings.llm_quota_per_day
    used = llm_audit.count_today(session, owner_token)
    unlimited = limit <= 0
    return LlmQuotaStatus(
        limit=limit,
        used=used,
        remaining=0 if unlimited else max(0, limit - used),
        unlimited=unlimited,
        reset_at=llm_audit.next_day_start(),
    )
