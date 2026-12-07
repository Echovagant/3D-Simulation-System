"""第 3 条 3a：失败分类、厂商留证、网络失败同厂商自动重试一次。

**不联网、不碰真 key**：厂商端点一律是 ``httpx.MockTransport`` 装的替身。
以前域名解析失败、连不上、超时全记成 ``upstream_unreachable``，回落只有
``fallback: true``；这里的用例盯着「每一种失败都有自己的种类与原话」。
"""

from __future__ import annotations

import json
import socket
import ssl
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import settings
from app.db import SessionLocal
from app.errors import ApiError
from app.models import LlmCallAudit
from app.services import key_vault, llm_failures, llm_proxy
from app.services.llm_failures import FailureKind

OWNER = "owner-token-under-test"


class FakeUpstream:
    """接住所有对厂商的请求，按剧本回响应或抛网络异常。"""

    def __init__(self, client: TestClient) -> None:
        self._client = client
        self.requests: list[httpx.Request] = []

    def install(self, handler: Any) -> FakeUpstream:
        def wrapped(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return handler(request)

        transport = httpx.MockTransport(wrapped)
        self._client.app.dependency_overrides[llm_proxy.get_transport] = lambda: transport
        return self

    @property
    def count(self) -> int:
        return len(self.requests)


@pytest.fixture(autouse=True)
def _isolate(monkeypatch: pytest.MonkeyPatch) -> Any:
    key_vault.clear_kek_cache()
    monkeypatch.setattr(settings, "llm_key_master_key", "unit-test-master-key")
    yield
    key_vault.clear_kek_cache()


@pytest.fixture
def upstream(client: TestClient) -> Any:
    fake = FakeUpstream(client)
    yield fake
    client.app.dependency_overrides.clear()


def _headers() -> dict[str, str]:
    return {"X-Owner-Token": OWNER}


def _store_key(client: TestClient, provider_id: str = "minimax", api_key: str = "sk-unit") -> None:
    response = client.post(
        "/api/llm/keys",
        json={"providerId": provider_id, "apiKey": api_key},
        headers=_headers(),
    )
    assert response.status_code == 201, response.text


def _complete(client: TestClient, payload: dict[str, Any] | None = None) -> httpx.Response:
    body = payload or {"messages": [{"role": "user", "content": "hi"}]}
    return client.post("/api/llm/complete", json=body, headers=_headers())


def _ok(content: str = "ok") -> httpx.Response:
    return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})


def _scripted(*items: httpx.Response | Exception) -> Any:
    """按顺序回响应；遇到异常就抛出去（MockTransport 要靠抛异常模拟网络失败）。"""
    answers = iter(items)

    def handler(request: httpx.Request) -> httpx.Response:
        item = next(answers)
        if isinstance(item, Exception):
            raise item
        return item

    return handler


def _rows() -> list[LlmCallAudit]:
    with SessionLocal() as session:
        return list(session.scalars(select(LlmCallAudit).order_by(LlmCallAudit.id)).all())


def _error_of(response: httpx.Response) -> ApiError:
    body = response.json()["error"]
    return ApiError(
        status_code=response.status_code,
        code=body["code"],
        message=body["message"],
        detail=body.get("detail"),
    )


def _calls(client: TestClient, ids: list[int]) -> list[dict[str, Any]]:
    response = client.get(
        "/api/llm/calls", params={"ids": ",".join(str(item) for item in ids)}, headers=_headers()
    )
    assert response.status_code == 200, response.text
    return response.json()


# --------------------------------------------------------------------------
# 分类本身：每一类都有自己的名字，不再混成 upstream_unreachable
# --------------------------------------------------------------------------


def _request() -> httpx.Request:
    return httpx.Request("POST", "https://api.minimax.io/v1/chat/completions")


@pytest.mark.parametrize(
    ("exception", "expected"),
    [
        (httpx.ReadTimeout("timed out", request=_request()), FailureKind.TIMEOUT),
        (httpx.ConnectTimeout("connect timeout", request=_request()), FailureKind.TIMEOUT),
        (httpx.ConnectError("refused", request=_request()), FailureKind.CONNECT_FAILED),
        (httpx.ReadError("reset", request=_request()), FailureKind.NETWORK_OTHER),
        (httpx.UnsupportedProtocol("bad scheme", request=_request()), FailureKind.NETWORK_OTHER),
    ],
)
def test_network_exceptions_are_classified(
    exception: httpx.RequestError, expected: FailureKind
) -> None:
    assert llm_failures.kind_for_request_error(exception) is expected


def test_dns_failure_is_not_a_plain_connect_failure() -> None:
    """域名解析失败与「连不上」是两种：本机 DNS 的问题不该被说成厂商不可达。"""
    exception = httpx.ConnectError("name resolution", request=_request())
    exception.__cause__ = socket.gaierror(-2, "Name or service not known")
    assert llm_failures.kind_for_request_error(exception) is FailureKind.DNS_FAILED
    assert llm_failures.error_code_for_kind(FailureKind.DNS_FAILED) == "upstream_dns_failed"
    # 与超时是两句不同的话（验收第 4 条）
    assert llm_failures.label(FailureKind.DNS_FAILED) != llm_failures.label(FailureKind.TIMEOUT)


def test_tls_failure_is_separated_from_other_network_errors() -> None:
    exception = httpx.ConnectError("cert", request=_request())
    exception.__cause__ = ssl.SSLCertVerificationError("certificate verify failed")
    assert llm_failures.kind_for_request_error(exception) is FailureKind.TLS_FAILED


@pytest.mark.parametrize(
    ("status", "expected", "legacy"),
    [
        (400, FailureKind.UPSTREAM_REJECTED, "upstream_client_error"),
        (401, FailureKind.UPSTREAM_REJECTED, "upstream_client_error"),
        (403, FailureKind.UPSTREAM_REJECTED, "upstream_client_error"),
        (429, FailureKind.RATE_LIMITED, "upstream_rate_limited"),
        (500, FailureKind.UPSTREAM_SERVER_ERROR, "upstream_server_error"),
        (503, FailureKind.UPSTREAM_SERVER_ERROR, "upstream_server_error"),
    ],
)
def test_status_codes_have_their_own_kind(status: int, expected: FailureKind, legacy: str) -> None:
    assert llm_failures.kind_for_status(status) is expected
    assert llm_failures.error_code_for_kind(expected) == legacy


def test_every_kind_has_a_plain_label_and_a_reason_shape() -> None:
    """每一类失败都配得上一句白话；结构化原因的字段固定，方便界面直接读。"""
    for kind in FailureKind:
        assert llm_failures.label(kind)
        reason = llm_failures.reason(kind, message="m", status_code=401, provider_id="p")
        assert set(reason) == {"kind", "label", "message", "statusCode", "providerId", "model"}
        assert reason["kind"] == kind.value
        assert reason["label"] == llm_failures.label(kind)


def test_network_kinds_are_the_only_retried_ones() -> None:
    for kind in FailureKind:
        assert llm_failures.is_network(kind) == (kind in llm_failures.NETWORK_KINDS)
    assert not llm_failures.is_network(None)
    assert not llm_failures.is_network("not-a-kind")


def test_legacy_error_codes_map_back_to_kinds() -> None:
    assert llm_failures.kind_from_error_code("upstream_unreachable") is FailureKind.NETWORK_OTHER
    assert llm_failures.kind_from_error_code("upstream_server_error") is (
        FailureKind.UPSTREAM_SERVER_ERROR
    )
    assert llm_failures.kind_from_error_code("nonsense") is None
    assert llm_failures.kind_from_error_code(None) is None


# --------------------------------------------------------------------------
# 网络失败：同一家先自动重试一次，两次各写一行调用记录
# --------------------------------------------------------------------------


def test_network_failure_is_retried_once_and_then_succeeds(
    client: TestClient, upstream: FakeUpstream
) -> None:
    """第一次连不上、第二次答上：这一步算模型出的，调用记录两行（第 1、2 次尝试）。"""
    upstream.install(
        _scripted(
            httpx.ConnectError("refused", request=_request()),
            _ok("second try"),
        )
    )
    _store_key(client)

    response = _complete(client)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["content"] == "second try"
    assert upstream.count == 2
    assert len(body["auditIds"]) == 2

    first, second = _rows()
    assert (first.attempt_no, first.ok, first.failure_kind) == (1, False, "connect_failed")
    assert first.provider_message
    assert first.provider_status_code is None
    assert (second.attempt_no, second.ok, second.failure_kind) == (2, True, None)


def test_two_network_failures_move_to_the_next_provider(
    client: TestClient, upstream: FakeUpstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """同一家连试两次都失败才换下一家；两家各两行记录，最后一次的种类如实。"""
    monkeypatch.setattr(settings, "llm_fallback_order", ["minimax", "deepseek"])
    upstream.install(_scripted(*[httpx.ConnectError("x", request=_request())] * 4))
    _store_key(client, "minimax")
    _store_key(client, "deepseek")

    response = _complete(client)
    assert response.status_code == 502
    error = response.json()["error"]
    assert error["code"] == "llm_provider_failed"
    assert upstream.count == 4
    attempts = error["detail"]["attempts"]
    assert [item["attempt"] for item in attempts] == [1, 2, 1, 2]
    assert [item["failureKind"] for item in attempts] == ["connect_failed"] * 4
    assert len(error["detail"]["auditIds"]) == 4

    reason = llm_failures.failure_from_error(_error_of(response))
    assert reason is not None
    assert reason["kind"] == "connect_failed"
    assert reason["providerId"] == "deepseek"


def test_second_attempt_vendor_rejection_stops_right_there(
    client: TestClient, upstream: FakeUpstream
) -> None:
    """第一次网络失败、第二次厂商 401：不再重试也不换家，原因是厂商拒绝（401）。"""
    upstream.install(
        _scripted(
            httpx.ReadTimeout("timed out", request=_request()),
            httpx.Response(401, json={"error": {"message": "login fail: bad key"}}),
        )
    )
    _store_key(client)

    response = _complete(client)
    assert response.status_code == 502
    error = response.json()["error"]
    assert error["code"] == "llm_upstream_failed"
    assert upstream.count == 2

    reason = llm_failures.failure_from_error(_error_of(response))
    assert reason is not None
    assert reason["kind"] == "upstream_rejected"
    assert reason["statusCode"] == 401
    assert reason["message"] == "login fail: bad key"


def test_rate_limit_is_not_retried_on_the_same_provider(
    client: TestClient, upstream: FakeUpstream
) -> None:
    """429 是厂商在应答，不属于网络类：不在同一家重试，直接按故障转移处理。"""
    upstream.install(lambda request: httpx.Response(429, json={"error": {"message": "slow down"}}))
    _store_key(client)

    response = _complete(client)
    assert response.status_code == 502
    assert upstream.count == 1
    (row,) = _rows()
    assert (row.attempt_no, row.failure_kind, row.provider_status_code) == (1, "rate_limited", 429)


# --------------------------------------------------------------------------
# 厂商留证：状态码、脱敏原话、失败种类、第几次尝试
# --------------------------------------------------------------------------


def test_vendor_rejection_leaves_status_message_and_kind(
    client: TestClient, upstream: FakeUpstream
) -> None:
    secret = "sk-live-SUPERSECRET-0123456789abcdef"  # secret-scan: allow
    upstream.install(
        lambda request: httpx.Response(
            401, json={"error": {"message": f"login fail: invalid api key {secret}"}}
        )
    )
    _store_key(client, api_key=secret)

    response = _complete(client)
    assert response.status_code == 502
    assert secret not in response.text

    (row,) = _rows()
    assert row.failure_kind == "upstream_rejected"
    assert row.provider_status_code == 401
    assert row.provider_message == f"login fail: invalid api key {'***'}"
    assert row.attempt_no == 1
    assert row.error_code == "upstream_client_error"

    (record,) = _calls(client, [row.id])
    assert record["providerStatusCode"] == 401
    assert record["providerMessage"] == "login fail: invalid api key ***"
    assert record["failureKind"] == "upstream_rejected"
    assert record["attemptNo"] == 1
    assert secret not in json.dumps(record)


def test_unreadable_vendor_reply_is_its_own_kind(
    client: TestClient, upstream: FakeUpstream
) -> None:
    upstream.install(lambda request: httpx.Response(200, text="<html>not json</html>"))
    _store_key(client)

    response = _complete(client)
    assert response.status_code == 502
    (row,) = _rows()
    assert row.failure_kind == "upstream_invalid_response"
    assert row.provider_status_code == 200


def test_successful_attempt_records_no_failure_fields(
    client: TestClient, upstream: FakeUpstream
) -> None:
    upstream.install(lambda request: _ok())
    _store_key(client)
    assert _complete(client).status_code == 200
    (row,) = _rows()
    assert row.failure_kind is None
    assert row.provider_status_code is None
    assert row.provider_message is None
    assert row.attempt_no == 1


# --------------------------------------------------------------------------
# 出网前的失败：配额、没配 Key、Key 被口令锁住
# --------------------------------------------------------------------------


def test_quota_exceeded_has_a_structured_reason(
    client: TestClient, upstream: FakeUpstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "llm_quota_per_day", 1)
    upstream.install(lambda request: _ok())
    _store_key(client)
    # 第一次把今天唯一一次额度用掉；第二次在出网前就该被拦下
    assert _complete(client).status_code == 200

    response = _complete(client)
    assert response.status_code == 429
    reason = llm_failures.failure_from_error(_error_of(response))
    assert reason is not None
    assert reason["kind"] == "quota_exceeded"
    assert upstream.count == 1


def test_missing_key_and_locked_key_are_two_different_reasons(client: TestClient) -> None:
    missing = _complete(
        client, {"providerId": "minimax", "messages": [{"role": "user", "content": "hi"}]}
    )
    assert missing.status_code == 404
    reason = llm_failures.failure_from_error(_error_of(missing))
    assert reason is not None
    assert reason["kind"] == "key_missing"

    locked = ApiError(
        status_code=422,
        code="passphrase_required",
        message="该密钥用用户口令加密，需要重新提交 passphrase",
    )
    locked_reason = llm_failures.failure_from_error(locked)
    assert locked_reason is not None
    assert locked_reason["kind"] == "key_locked"

    decrypt = ApiError(
        status_code=422,
        code="llm_invalid_request",
        message="密钥解密失败，请重新托管该厂商的 key",
    )
    decrypt_reason = llm_failures.failure_from_error(decrypt)
    assert decrypt_reason is not None
    assert decrypt_reason["kind"] == "key_locked"


def test_reason_from_attempt_tolerates_legacy_rows() -> None:
    """旧行只有 errorCode：也能反推出种类；什么都没有时不编原因。"""
    legacy = {"providerId": "minimax", "model": "m", "errorCode": "upstream_server_error"}
    reason = llm_failures.reason_from_attempt(legacy)
    assert reason is not None
    assert reason["kind"] == "upstream_server_error"
    assert llm_failures.reason_from_attempt({"providerId": "minimax"}) is None
    assert llm_failures.failure_from_error(ApiError(status_code=500, code="x", message="x")) is None
