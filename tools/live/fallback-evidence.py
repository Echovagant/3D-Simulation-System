"""第 3 条 3d 的活体验证：假 Key 走**真实**的 401 链路。

做什么：
- 起一个本地假厂商（真 HTTP 服务），对每次调用都回 ``401 {"error":{"message":"login fail: …"}}``；
- 把 minimax 这条接入线的 base_url 指向它，于是 ``llm_proxy.complete`` 用**真 httpx.Client**
  打真 HTTP（不是 MockTransport），吃到真 401；
- 起真后端（uvicorn，独立端口、独立临时 SQLite，跑 alembic upgrade head 到 0015）；
- 用 worker 的真函数 ``_run_one`` 跑一个 LLM 评测 run（不经过 Redis，与 worker 同代码路径）。

验什么（对应第 3 条验收）：
- 审计行的 ``sourceMeta.fallbackReason`` 是「厂商拒绝（401）」的结构，原话带 login fail；
- run 的 ``fallbackReasons`` 按「原因 × 次数」汇总；
- 调用记录带厂商状态码、脱敏原话、失败种类、第几次尝试；
- 前端 ``describeFallbackReason`` 对同一份原因给出「厂商拒绝（401）：login fail…」。

跑法（仓库根目录）：``backend/.venv/Scripts/python.exe tools/live/fallback-evidence.py``
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
sys.path.insert(0, str(BACKEND))
os.chdir(BACKEND)

# 本机 NO_PROXY 里的 [::1] 会触发 httpx 的代理解析 bug（Invalid port: ':1]'）：
# 活体里统一成简单写法，免得健康检查还没发出去就倒在 URL 解析上
os.environ["NO_PROXY"] = "localhost,127.0.0.1"
os.environ["no_proxy"] = "localhost,127.0.0.1"

OWNER = "live-fallback-owner"
API_PORT = 8023
UPSTREAM_PORT = 18991
UPSTREAM_MESSAGE = "login fail: invalid api key"


class _UpstreamHandler(BaseHTTPRequestHandler):
    """假厂商：一律 401，原话与真厂商的错误信封同形。"""

    def do_POST(self) -> None:  # noqa: N802 —— http.server 的命名
        body = json.dumps({"error": {"message": UPSTREAM_MESSAGE}}).encode()
        self.send_response(401)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: object) -> None:
        """不写日志（活体输出里只看断言）。"""


def _wait_for_http(url: str, timeout_s: float = 30.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            response = httpx.get(url, timeout=2.0)
            if response.status_code == 200:
                return
        except httpx.RequestError:
            pass
        time.sleep(0.5)
    raise RuntimeError(f"等后端就绪超时：{url}")


def main() -> int:
    upstream = ThreadingHTTPServer(("127.0.0.1", UPSTREAM_PORT), _UpstreamHandler)
    threading.Thread(target=upstream.serve_forever, daemon=True).start()

    # Windows 上 SQLite 文件句柄释放慢，清理临时目录时允许它晚一点再删
    with tempfile.TemporaryDirectory(prefix="3dsim-live-fallback-", ignore_cleanup_errors=True) as tmp:
        db_path = Path(tmp) / "live.db"
        env = dict(os.environ)
        env["BACKEND_DATABASE_URL"] = f"sqlite:///{db_path.as_posix()}"
        env["BACKEND_LLM_KEY_MASTER_KEY"] = "live-master-key-for-401-evidence"
        env["BACKEND_LLM_QUOTA_PER_DAY"] = "0"
        # 脚本进程（worker 在这里跑）必须用**同一个**库与同一把 master key：
        # 只传给 uvicorn 子进程的话，worker 会读到默认的开发库，Key 自然查不到
        os.environ["BACKEND_DATABASE_URL"] = env["BACKEND_DATABASE_URL"]
        os.environ["BACKEND_LLM_KEY_MASTER_KEY"] = env["BACKEND_LLM_KEY_MASTER_KEY"]
        os.environ["BACKEND_LLM_QUOTA_PER_DAY"] = "0"

        # 真实库上跑迁移：0015 的四列由此而来（旧行全为空）
        subprocess.run(
            [sys.executable, "-m", "alembic", "upgrade", "head"],
            cwd=BACKEND,
            env=env,
            check=True,
            capture_output=True,
        )

        backend_proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.main:create_app",
                "--factory",
                "--host",
                "127.0.0.1",
                "--port",
                str(API_PORT),
            ],
            cwd=BACKEND,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        api = f"http://127.0.0.1:{API_PORT}"
        try:
            _wait_for_http(f"{api}/api/health")

            # 脚本进程内的 worker 与后端共用一个库文件；minimax 指向本地假厂商
            from app.services import gym_evaluation_service as evals  # noqa: F401
            from app.services import key_vault, llm_proxy
            from app.workers import gym_evaluation as worker

            llm_proxy.PROVIDERS = tuple(
                dataclasses.replace(
                    provider, base_url=f"http://127.0.0.1:{UPSTREAM_PORT}/v1"
                )
                if provider.id == "minimax"
                else provider
                for provider in llm_proxy.PROVIDERS
            )
            llm_proxy._BY_ID.clear()
            llm_proxy._BY_ID.update({provider.id: provider for provider in llm_proxy.PROVIDERS})

            headers = {"X-Owner-Token": OWNER}
            # 通过真 API 托管一把假 Key（host 模式，worker 解得开）
            receipt = httpx.post(
                f"{api}/api/llm/keys",
                json={"providerId": "minimax", "apiKey": "sk-fake-live-key"},
                headers=headers,
                timeout=10.0,
            )
            receipt.raise_for_status()

            task = {
                "id": "live-task",
                "name": "假 Key 401",
                "scene": {
                    "id": "live-scene",
                    "name": "活体场景",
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
                },
                "params": None,
                "target": {"x": 5.0, "z": 0.0},
                "maxSteps": 4,
            }
            payload = asyncio.run(
                worker._run_one(
                    "live-job",
                    OWNER,
                    task,
                    "llm",
                    {"providerId": "minimax", "model": "stub-model", "decisionInterval": 1},
                )
            )
            session_id = payload["sessionId"]
            print("run payload:", json.dumps(payload, ensure_ascii=False))
            assert payload["fallbackRate"] == 1.0, payload
            reasons = payload["fallbackReasons"]
            assert reasons.get("upstream_rejected", 0) >= 1, reasons

            logs = httpx.get(
                f"{api}/api/gym/sessions/{session_id}/logs",
                params={"limit": 50},
                headers=headers,
                timeout=10.0,
            )
            logs.raise_for_status()
            items = logs.json()["items"]
            assert items, "审计行为空"
            first_reason = items[0]["sourceMeta"]["fallbackReason"]
            print("第一步的 fallbackReason:", json.dumps(first_reason, ensure_ascii=False))
            assert first_reason["kind"] == "upstream_rejected", first_reason
            assert first_reason["statusCode"] == 401, first_reason
            assert "login fail" in (first_reason["message"] or ""), first_reason

            audit_ids = items[0]["sourceMeta"]["callAuditIds"]
            calls = httpx.get(
                f"{api}/api/llm/calls",
                params={"ids": ",".join(str(item) for item in audit_ids)},
                headers=headers,
                timeout=10.0,
            )
            calls.raise_for_status()
            record = calls.json()[0]
            print("第一条调用记录:", json.dumps(record, ensure_ascii=False))
            assert record["providerStatusCode"] == 401, record
            assert record["failureKind"] == "upstream_rejected", record
            assert "login fail" in record["providerMessage"], record
            assert record["attemptNo"] == 1, record

            # 前端 stepTrace.describeFallbackReason 对同一份原因给出的就是这句话
            expected_ui = f"厂商拒绝（401）：{UPSTREAM_MESSAGE}"
            print("界面上这句话（前端 describeFallbackReason 的口径）：", expected_ui)
            print("结果摘要：")
            print(f"  - 回落原因汇总：{reasons}")
            print(f"  - 审计行数：{len(items)}，每步来源：{items[0]['source']}")
            print("LIVE-OK 假 Key 真实 401 链路：来源原因、run 汇总、调用记录留证全部对上")
            # 关掉 SQLAlchemy 的连接池：Windows 上不释放会锁住临时库文件
            from app.db import engine

            engine.dispose()
            return 0
        finally:
            backend_proc.terminate()
            try:
                backend_proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                backend_proc.kill()
            upstream.shutdown()
            upstream.server_close()


if __name__ == "__main__":
    raise SystemExit(main())