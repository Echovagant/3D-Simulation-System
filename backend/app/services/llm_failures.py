"""一次 LLM 调用为什么没走通：统一的失败分类。

以前调用记录只有一个粗分类 ``error_code``，域名解析失败、连接超时、读超时
全混成 ``upstream_unreachable``，回落步更是只有一个 ``fallback: true``——
事后分不清是额度、Key、网络还是厂商拒绝。

这里把失败分成四段，每段再细分：

* **出网前**：配额用完 / 没配 Key / Key 被口令锁住 / 预算用完 / 已降级 / 冷却；
* **网络**：域名解析失败 / 连不上 / 超时 / 证书 / 其它；
* **厂商**：拒绝（4xx）/ 限流（429）/ 服务出错（5xx）/ 返回读不懂；
* **拿到回复后**：空 / 被截断 / 解析不出 / 提议非法。

``error_code`` 保留下来给旧调用方与旧行用，但网络那一类按这里拆开；
``failure_kind`` 是新的统一口径，调用记录、错误详情、回落原因都用它。
"""

from __future__ import annotations

import socket
import ssl
from collections.abc import Mapping
from enum import StrEnum
from typing import Any

import httpx

from app.errors import ApiError


class FailureKind(StrEnum):
    """统一失败分类。落库与对外都用这个字符串。"""

    # ---- 出网前：根本没打到厂商 ----
    QUOTA_EXCEEDED = "quota_exceeded"
    KEY_MISSING = "key_missing"
    KEY_LOCKED = "key_locked"
    BUDGET_EXHAUSTED = "budget_exhausted"
    DEGRADED = "degraded"
    COOLDOWN = "cooldown"
    # ---- 网络：打了，但没拿到厂商的应答 ----
    DNS_FAILED = "dns_failed"
    CONNECT_FAILED = "connect_failed"
    TIMEOUT = "timeout"
    TLS_FAILED = "tls_failed"
    NETWORK_OTHER = "network_other"
    # ---- 厂商：拿到了应答，但厂商没给想要的结果 ----
    UPSTREAM_REJECTED = "upstream_rejected"
    RATE_LIMITED = "rate_limited"
    UPSTREAM_SERVER_ERROR = "upstream_server_error"
    UPSTREAM_INVALID_RESPONSE = "upstream_invalid_response"
    # ---- 拿到回复后：正文有了，但用不起来 ----
    EMPTY_CONTENT = "empty_content"
    TRUNCATED = "truncated"
    PARSE_FAILED = "parse_failed"
    INVALID_PROPOSAL = "invalid_proposal"


NETWORK_KINDS: frozenset[FailureKind] = frozenset(
    {
        FailureKind.DNS_FAILED,
        FailureKind.CONNECT_FAILED,
        FailureKind.TIMEOUT,
        FailureKind.TLS_FAILED,
        FailureKind.NETWORK_OTHER,
    }
)

# 每一类的一句白话（前端 stepTrace 也有一份，措辞以那里为准；这里给后端落库与日志用）
_LABELS: dict[FailureKind, str] = {
    FailureKind.QUOTA_EXCEEDED: "今天的托管调用额度用完了",
    FailureKind.KEY_MISSING: "这家厂商还没有托管 Key",
    FailureKind.KEY_LOCKED: "Key 被口令锁住，worker 解不开",
    FailureKind.BUDGET_EXHAUSTED: "这一次运行的模型调用预算用完了",
    FailureKind.DEGRADED: "连续几次没问成，本局已降级为规则策略",
    FailureKind.COOLDOWN: "出网口在冷却期，暂时不能问模型",
    FailureKind.DNS_FAILED: "厂商域名解析失败",
    FailureKind.CONNECT_FAILED: "连不上厂商",
    FailureKind.TIMEOUT: "等厂商应答超时",
    FailureKind.TLS_FAILED: "与厂商的证书校验没通过",
    FailureKind.NETWORK_OTHER: "网络层失败",
    FailureKind.UPSTREAM_REJECTED: "厂商拒绝了这次请求",
    FailureKind.RATE_LIMITED: "厂商限流",
    FailureKind.UPSTREAM_SERVER_ERROR: "厂商服务出错",
    FailureKind.UPSTREAM_INVALID_RESPONSE: "厂商的返回读不懂",
    FailureKind.EMPTY_CONTENT: "模型给了空回复",
    FailureKind.TRUNCATED: "模型回复被截断（输出预算用完）",
    FailureKind.PARSE_FAILED: "模型回复解析不出",
    FailureKind.INVALID_PROPOSAL: "模型给出的提议不合法",
}

# 旧口径 error_code 的映射：保留旧字符串，只把原来混成一类的网络失败拆开
_ERROR_CODES: dict[FailureKind, str] = {
    FailureKind.QUOTA_EXCEEDED: "llm_quota_exceeded",
    FailureKind.KEY_MISSING: "llm_key_missing",
    FailureKind.KEY_LOCKED: "llm_key_locked",
    FailureKind.BUDGET_EXHAUSTED: "llm_budget_exhausted",
    FailureKind.DEGRADED: "llm_degraded",
    FailureKind.COOLDOWN: "llm_cooldown",
    FailureKind.DNS_FAILED: "upstream_dns_failed",
    FailureKind.CONNECT_FAILED: "upstream_connect_failed",
    FailureKind.TIMEOUT: "upstream_timeout",
    FailureKind.TLS_FAILED: "upstream_tls_failed",
    FailureKind.NETWORK_OTHER: "upstream_unreachable",
    FailureKind.UPSTREAM_REJECTED: "upstream_client_error",
    FailureKind.RATE_LIMITED: "upstream_rate_limited",
    FailureKind.UPSTREAM_SERVER_ERROR: "upstream_server_error",
    FailureKind.UPSTREAM_INVALID_RESPONSE: "upstream_invalid_response",
    FailureKind.EMPTY_CONTENT: "upstream_empty_content",
    FailureKind.TRUNCATED: "upstream_truncated",
    FailureKind.PARSE_FAILED: "proposal_parse_failed",
    FailureKind.INVALID_PROPOSAL: "proposal_invalid",
}

# 旧的 error_code → 新分类（旧行只有 error_code 时用；认不出的归到其它）
_BY_ERROR_CODE: dict[str, FailureKind] = {
    "upstream_unreachable": FailureKind.NETWORK_OTHER,
    "upstream_rate_limited": FailureKind.RATE_LIMITED,
    "upstream_server_error": FailureKind.UPSTREAM_SERVER_ERROR,
    "upstream_client_error": FailureKind.UPSTREAM_REJECTED,
    "upstream_invalid_response": FailureKind.UPSTREAM_INVALID_RESPONSE,
    "llm_quota_exceeded": FailureKind.QUOTA_EXCEEDED,
    "llm_key_missing": FailureKind.KEY_MISSING,
    "llm_key_locked": FailureKind.KEY_LOCKED,
}


def is_network(kind: FailureKind | str | None) -> bool:
    """网络类失败：同一厂商值得自动重试一次，两次都失败才换下一家。"""
    if kind is None:
        return False
    try:
        return FailureKind(kind) in NETWORK_KINDS
    except ValueError:
        return False


def kind_for_status(status_code: int) -> FailureKind:
    """按厂商的 HTTP 状态码分类。401/403 与其它 4xx 都是「厂商拒绝」。"""
    if status_code == 429:
        return FailureKind.RATE_LIMITED
    if status_code >= 500:
        return FailureKind.UPSTREAM_SERVER_ERROR
    return FailureKind.UPSTREAM_REJECTED


def kind_for_request_error(exc: httpx.RequestError) -> FailureKind:
    """按网络异常分类：域名解析失败、连不上、超时、证书，不再混成一类。"""
    if isinstance(exc, httpx.TimeoutException):
        return FailureKind.TIMEOUT
    cause = exc.__cause__ or exc.__context__
    if isinstance(cause, socket.gaierror):
        return FailureKind.DNS_FAILED
    if isinstance(cause, ssl.SSLError):
        return FailureKind.TLS_FAILED
    if isinstance(exc, httpx.ConnectError):
        return FailureKind.CONNECT_FAILED
    return FailureKind.NETWORK_OTHER


def error_code_for_kind(kind: FailureKind | str) -> str:
    """新分类对应的旧口径 error_code（兼容旧调用方与旧行）。"""
    return _ERROR_CODES.get(FailureKind(kind), "upstream_unreachable")


def kind_from_error_code(error_code: str | None) -> FailureKind | None:
    """旧 error_code 反查新分类；认不出返回 None（不瞎编）。"""
    if not error_code:
        return None
    return _BY_ERROR_CODE.get(error_code)


def label(kind: FailureKind | str) -> str:
    """这一类的一句白话。"""
    try:
        return _LABELS[FailureKind(kind)]
    except (ValueError, KeyError):
        return "模型调用没走通"


def reason(
    kind: FailureKind | str,
    *,
    message: str | None = None,
    status_code: int | None = None,
    provider_id: str | None = None,
    model: str | None = None,
) -> dict[str, Any]:
    """结构化的回落原因：写进步来源的 ``fallbackReason``、评测的 ``fallbackReasons``。

    ``kind`` 是程序可判的分类，``label`` 是给人看的一句；``message`` 放厂商原话
    （脱敏、截断过）或更具体的说明，没有就是 None。
    """
    return {
        "kind": FailureKind(kind).value,
        "label": label(kind),
        "message": message,
        "statusCode": status_code,
        "providerId": provider_id,
        "model": model,
    }


def reason_from_attempt(attempt: Mapping[str, Any]) -> dict[str, Any] | None:
    """从错误详情里的一次尝试（``_attempt_detail`` 的形状）构造回落原因。"""
    raw_kind = attempt.get("failureKind")
    kind = raw_kind or kind_from_error_code(attempt.get("errorCode"))
    if kind is None:
        return None
    status = attempt.get("status")
    return reason(
        kind,
        message=attempt.get("message") if isinstance(attempt.get("message"), str) else None,
        status_code=status if isinstance(status, int) and not isinstance(status, bool) else None,
        provider_id=attempt.get("providerId"),
        model=attempt.get("model"),
    )


def failure_from_error(error: ApiError) -> dict[str, Any] | None:
    """从 ``llm_proxy.complete`` 抛出的错误里取结构化的失败原因。

    出网前（配额 / 没配 Key / Key 被锁）按错误码给；打过厂商的按最后一次尝试给——
    每一次尝试的种类与原话都在 ``detail.attempts`` 里，取最后一次是因为它就是
    「最后没走通的那一步」，前面的尝试在调用记录里逐条查得到。
    """
    if error.code == "llm_quota_exceeded":
        return reason(FailureKind.QUOTA_EXCEEDED, message=error.message)
    if error.code == "llm_key_missing":
        return reason(FailureKind.KEY_MISSING, message=error.message)
    if error.code == "passphrase_required":
        return reason(FailureKind.KEY_LOCKED, message=error.message)
    if error.code == "llm_invalid_request" and "解密" in error.message:
        return reason(FailureKind.KEY_LOCKED, message=error.message)
    detail = error.detail
    if isinstance(detail, Mapping):
        attempts = detail.get("attempts")
        if isinstance(attempts, list) and attempts:
            last = attempts[-1]
            if isinstance(last, Mapping):
                return reason_from_attempt(last)
    return None
