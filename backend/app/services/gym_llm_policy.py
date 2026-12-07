"""Agent 评测台 · LLM 力策略（后端移植）。

从 ``src/services/llm/gymDecision.ts`` 与 ``src/services/gym/llmPolicy.ts``
逐条移植，口径一处分叉都不该有：

* **提示词与快照**：system prompt 原文、``agent_position`` / ``safe_force_limit``
  等字段名与截断规则不变；
* **解析闸门**：模型输出不可信，``parse_force_proposal`` **永不抛异常**，
  合力模长超过 ``forceLimit × 0.8`` 时等比缩回安全线；
* **策略状态机**：第 0 步必须决策、之后每 N 步一次；预算
  ``min(ceil(maxSteps / N), 60)``；连续失败 3 次或预算耗尽即降级，
  降级后余下每一步都回落 proportional；冷却拦截不占调用预算。

出网口由调用方注入（worker 传 ``llm_proxy.complete`` 的异步包装），
这一层不碰 Key、不碰网络——单测可以只喂替身。
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from app.services import llm_failures

# 默认力上限：后端口径是 30 × 质量，默认质量 1kg → 30N
DEFAULT_FORCE_LIMIT = 30.0
# 提议的安全余量：合力模长最多用到力上限的 80%
FORCE_MARGIN = 0.8

# 规则策略：恒定推力出力占上限比例 / 比例控制最大出力比例与增益
CONSTANT_POLICY_RATIO = 0.5
PROPORTIONAL_POLICY_MAX_RATIO = 0.8
PROPORTIONAL_POLICY_GAIN = 2.0

# LLM 策略：默认间隔、间隔范围、单 run 硬上限、连续失败阈值
LLM_POLICY_DEFAULT_INTERVAL = 5
LLM_POLICY_MIN_INTERVAL = 1
LLM_POLICY_MAX_INTERVAL = 20
LLM_POLICY_DEFAULT_MAX_CALLS = 60
LLM_POLICY_MAX_FAILURES = 3

# 单次决策的输出上限，与前端 llmConfig.controllerMaxTokens 一致
CONTROLLER_MAX_TOKENS = 512

FORCE_DECISION_SYSTEM_PROMPT = (
    "你是 3D 仿真场地里的推力控制器。场地是水平地面，一个刚体智能体放在地面上，"
    "你只能通过施加水平方向的力影响它的运动，不能直接改坐标。\n\n"
    "坐标里 x 与 z 是水平方向，y 是竖直方向。力的单位是牛（N）。\n\n"
    "你只能输出一个 JSON 对象，字段名必须原样使用：\n"
    '{"forceX": <数字>, "forceZ": <数字>}\n\n'
    "要求：\n"
    "1. 只输出 JSON 本身，不要解释文字，不要 Markdown 代码块。\n"
    "2. forceX 与 forceZ 都是有限数字；两个力的合力模长不能超过输入里的 safe_force_limit。\n"
    "3. 根据观测选择合适的推力：离目标越远可以用越大的力，接近目标时减小力度，避免冲过头。\n"
    "4. 上一步 reward 为正说明方向合适，可以延续当前方向；"
    '回合已结束（terminated 或 truncated 为 true）时输出 {"forceX": 0, "forceZ": 0}。'
)
# 提示词版本 = 提示词正文的内容哈希：改了提示词它就变，不靠人记得去改版本号。
# 写进每一条 LLM 来源的审计行，事后能对上「这一步是哪版提示词出的主意」。
PROMPT_VERSION = (
    "force-decision@"
    + hashlib.sha256(FORCE_DECISION_SYSTEM_PROMPT.encode("utf-8")).hexdigest()[:12]
)
# 模型原话留档的长度上限（与前端一致）
RAW_MAX_CHARS = 200


def _round4(value: float) -> float:
    """与前端 ``Number(value.toFixed(4))`` 同口径（四舍五入，非银行家舍入）。"""
    return float(Decimal(repr(float(value))).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))


def _finite_positive(value: float, fallback: float) -> float:
    return value if math.isfinite(value) and value > 0 else fallback


def compute_rule_force(
    policy: str,
    observation: Mapping[str, Any],
    force_limit: float,
) -> tuple[float, float]:
    """规则策略算一步推力，与 ``computeGymEvalForce`` 逐位一致。

    方向永远是「智能体位置 → 目标」的单位向量；力大小由策略决定。
    """
    agent = observation.get("agent")
    if not isinstance(agent, Mapping) or not isinstance(agent.get("position"), Mapping):
        return 0.0, 0.0

    position = agent["position"]
    target = observation.get("target")
    if not isinstance(target, Mapping):
        return 0.0, 0.0

    dx = float(target.get("x", 0.0)) - float(position.get("x", 0.0))
    dz = float(target.get("z", 0.0)) - float(position.get("z", 0.0))
    distance = math.hypot(dx, dz)
    limit = _finite_positive(float(force_limit), DEFAULT_FORCE_LIMIT)

    if policy == "constant":
        requested = limit * CONSTANT_POLICY_RATIO
    else:
        requested = min(limit * PROPORTIONAL_POLICY_MAX_RATIO, distance * PROPORTIONAL_POLICY_GAIN)

    if not distance > 0 or not requested > 0:
        return 0.0, 0.0

    # 留 1e-9 的相对余量：贴着上限的浮点舍入仍可能多出 1 ulp
    magnitude = min(requested, limit * (1 - 1e-9))
    force_x = (dx / distance) * magnitude
    force_z = (dz / distance) * magnitude

    actual = math.hypot(force_x, force_z)
    if actual > limit:
        scale = limit / actual
        return force_x * scale, force_z * scale
    return force_x, force_z


def build_decision_snapshot(
    observation: Mapping[str, Any],
    last_step: Mapping[str, Any] | None,
    force_limit: float,
) -> dict[str, Any]:
    """从观测拼一份决策快照（纯函数），字段与 ``GymDecisionSnapshot`` 一致。"""
    limit = _finite_positive(float(force_limit), DEFAULT_FORCE_LIMIT)
    agent = observation.get("agent")
    position = agent.get("position") if isinstance(agent, Mapping) else None
    velocity = agent.get("velocity") if isinstance(agent, Mapping) else None
    raw_target = observation.get("target")
    target: Mapping[str, Any] = raw_target if isinstance(raw_target, Mapping) else {}

    return {
        "agentPosition": dict(position) if isinstance(position, Mapping) else None,
        "agentVelocity": dict(velocity) if isinstance(velocity, Mapping) else None,
        "target": {"x": float(target.get("x", 0.0)), "z": float(target.get("z", 0.0))},
        "distance": float(observation.get("distance", 0.0) or 0.0),
        "step": int(observation.get("step", 0) or 0),
        "maxSteps": int(observation.get("maxSteps", 0) or 0),
        "forceLimit": limit,
        "lastStep": (
            {
                "reward": float(last_step.get("reward", 0.0)),
                "terminated": bool(last_step.get("terminated", False)),
                "truncated": bool(last_step.get("truncated", False)),
            }
            if last_step is not None
            else None
        ),
    }


def snapshot_to_payload(snapshot: Mapping[str, Any]) -> dict[str, Any]:
    """快照 → 给模型看的 JSON（字段名英文下划线，语义在系统提示词里讲清楚）。"""
    return {
        "agent_position": snapshot.get("agentPosition"),
        "agent_velocity": snapshot.get("agentVelocity"),
        "target": snapshot.get("target"),
        "distance": snapshot.get("distance"),
        "force_limit": snapshot.get("forceLimit"),
        "safe_force_limit": _round4(float(snapshot.get("forceLimit", 0.0)) * FORCE_MARGIN),
        "step": snapshot.get("step"),
        "max_steps": snapshot.get("maxSteps"),
        "last_step": snapshot.get("lastStep"),
    }


def build_decision_messages(snapshot: Mapping[str, Any]) -> list[dict[str, str]]:
    """构造力决策消息（系统提示词 + 快照 JSON）。"""
    return [
        {"role": "system", "content": FORCE_DECISION_SYSTEM_PROMPT},
        {
            "role": "user",
            "content": json.dumps(
                snapshot_to_payload(snapshot), ensure_ascii=False, separators=(",", ":")
            ),
        },
    ]


def extract_json_object(raw: str) -> str | None:
    """从模型输出里抠出第一个完整 JSON 对象（与 ``extractJsonObject`` 一致）。

    模型常在 JSON 外面裹一段话或 ```json 代码块；这里按括号深度找，
    字符串里的花括号不算数。
    """
    if not raw:
        return None
    text = re.sub(r"```(?:json)?", " ", raw, flags=re.IGNORECASE)
    start = text.find("{")
    if start < 0:
        return None

    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
            continue
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return text[start : index + 1]
    return None


def to_finite_number(value: Any) -> float | None:
    """字符串 / 数字 → 有限数字。

    ``Number(null)`` / ``Number('')`` 都会静默变 0，不能放进来；
    bool 也不算数字。
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        number = float(value)
        return number if math.isfinite(number) else None
    if isinstance(value, str) and value.strip() != "":
        try:
            number = float(value)
        except ValueError:
            return None
        return number if math.isfinite(number) else None
    return None


@dataclass(frozen=True)
class ForceProposal:
    """解析后的力提议。失败时 ``ok=False``，``error`` 是可读原因。"""

    ok: bool
    force_x: float = 0.0
    force_z: float = 0.0
    clamped: bool = False
    original: tuple[float, float] | None = None
    error: str | None = None


def parse_force_proposal(content: str, force_limit: float) -> ForceProposal:
    """解析模型输出。**永不抛异常**——一切畸形都转成 ``ok=False``。"""
    limit = float(force_limit) if math.isfinite(float(force_limit)) else math.nan
    if not math.isfinite(limit) or limit <= 0:
        return ForceProposal(ok=False, error="力上限非法，提议没法校验")

    raw = extract_json_object(content)
    if raw is None:
        return ForceProposal(ok=False, error="模型没有返回 JSON（找不到对象）")

    try:
        parsed = json.loads(raw)
    except ValueError:
        return ForceProposal(ok=False, error="模型返回的 JSON 无法解析")
    if not isinstance(parsed, dict):
        return ForceProposal(
            ok=False, error='提议要是一个 JSON 对象：{ "forceX": 数字, "forceZ": 数字 }'
        )

    force_x = to_finite_number(parsed.get("forceX"))
    force_z = to_finite_number(parsed.get("forceZ"))
    if force_x is None or force_z is None:
        return ForceProposal(ok=False, error="forceX 与 forceZ 都要给，且必须是有限数字")

    safe_limit = limit * FORCE_MARGIN
    magnitude = math.hypot(force_x, force_z)
    if magnitude > safe_limit:
        scale = safe_limit / magnitude
        return ForceProposal(
            ok=True,
            force_x=_round4(force_x * scale),
            force_z=_round4(force_z * scale),
            clamped=True,
            original=(_round4(force_x), _round4(force_z)),
        )
    return ForceProposal(ok=True, force_x=_round4(force_x), force_z=_round4(force_z))


@dataclass(frozen=True)
class LlmInvokeResult:
    """一次出网的结果：正文 + token 用量 + 实际服务的那一家。

    ``provider_id`` / ``model`` 是真正应答的厂商与模型（故障转移时可能不是请求里
    指定的那家），写进审计行用；出网层给不出来时留空。
    ``audit_ids`` 是托管通道为这次请求写下的调用记录行号（故障转移里失败的尝试也在内）；
    ``error`` 是出网层给出的失败原因，有它时正文为空。
    """

    content: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    provider_id: str | None = None
    model: str | None = None
    audit_ids: tuple[int, ...] = ()
    error: str | None = None
    # 出网层给的结构化失败原因（llm_failures.reason 的形状）：配额 / Key / 网络 / 厂商
    failure: Mapping[str, Any] | None = None
    # 厂商的结束原因：length 表示输出预算用完、正文被截断
    finish_reason: str | None = None


# 出网口：消息列表 + 输出上限 → 正文与用量；失败允许抛异常（由这一层兜住）
LlmInvoke = Callable[[Sequence[dict[str, str]], int], Awaitable[LlmInvokeResult]]


@dataclass(frozen=True)
class ProposalResult:
    """一次提议的最终结果（解析 + 用量）。"""

    ok: bool
    force_x: float = 0.0
    force_z: float = 0.0
    clamped: bool = False
    original: tuple[float, float] | None = None
    prompt_tokens: int = 0
    completion_tokens: int = 0
    error: str | None = None
    provider_id: str | None = None
    model: str | None = None
    # 模型原话（截到 RAW_MAX_CHARS），只在解析成功时保留
    raw: str | None = None
    # 这次出网对应的托管调用记录行号：成败都带着，事后查得到「这一步问过哪几次」
    audit_ids: tuple[int, ...] = ()
    # 这一步没走通的结构化原因（llm_failures.reason 的形状）；成功时为 None
    failure: Mapping[str, Any] | None = None


async def propose_force_action(
    snapshot: Mapping[str, Any],
    force_limit: float,
    invoke: LlmInvoke,
) -> ProposalResult:
    """快照 → 提示词 → 出网 → 解析。**永不抛异常**。"""
    try:
        result = await invoke(build_decision_messages(snapshot), CONTROLLER_MAX_TOKENS)
    except Exception as exc:  # noqa: BLE001 —— 出网失败也要变成可读原因
        message = str(exc) or "LLM 调用异常"
        return ProposalResult(
            ok=False,
            error=f"LLM 调用异常：{message}",
            failure=llm_failures.reason(
                llm_failures.FailureKind.NETWORK_OTHER, message=message
            ),
        )

    if not result.content:
        if result.failure is not None:
            failure = dict(result.failure)
        elif result.finish_reason == "length":
            failure = llm_failures.reason(
                llm_failures.FailureKind.TRUNCATED,
                message=result.error or "输出预算用完，正文被截断",
            )
        else:
            failure = llm_failures.reason(
                llm_failures.FailureKind.EMPTY_CONTENT,
                message=result.error or "模型返回了空内容，可稍后重试",
            )
        return ProposalResult(
            ok=False,
            error=result.error or "模型返回了空内容，可稍后重试",
            audit_ids=result.audit_ids,
            failure=failure,
        )

    parsed = parse_force_proposal(result.content, float(snapshot.get("forceLimit", 0.0)))
    if not parsed.ok:
        # 「找不到 JSON / JSON 解析不了 / 不是对象」是解析不出；力上限非法、字段缺失是提议非法
        kind = (
            llm_failures.FailureKind.PARSE_FAILED
            if "JSON" in (parsed.error or "")
            else llm_failures.FailureKind.INVALID_PROPOSAL
        )
        return ProposalResult(
            ok=False,
            error=parsed.error,
            audit_ids=result.audit_ids,
            failure=llm_failures.reason(kind, message=parsed.error),
        )

    return ProposalResult(
        ok=True,
        force_x=parsed.force_x,
        force_z=parsed.force_z,
        clamped=parsed.clamped,
        original=parsed.original,
        prompt_tokens=result.prompt_tokens,
        completion_tokens=result.completion_tokens,
        provider_id=result.provider_id,
        model=result.model,
        raw=result.content[:RAW_MAX_CHARS],
        audit_ids=result.audit_ids,
    )


@dataclass
class LlmPolicyState:
    """一个 run 的 LLM 策略状态（每步用返回值覆盖）。"""

    last_action: tuple[float, float] | None = None
    last_decision_step: int = -1
    # 上一次成功决策是哪家模型出的：沿用它出的力时，审计行要写得出「这个力是谁定的」
    last_provider_id: str | None = None
    last_model: str | None = None
    llm_calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    fallback_steps: int = 0
    clamped_actions: int = 0
    consecutive_failures: int = 0
    degraded_at_step: int | None = None
    budget_exhausted: bool = False
    # 上一次没问成的结构化原因：非决策步没有旧力可沿、只能规则顶上时，拿它说明为什么
    last_failure: dict[str, Any] | None = None


@dataclass(frozen=True)
class LlmPolicyConfig:
    """LLM 策略配置。provider / model 只给 worker 拼调用用。"""

    decision_interval: int = LLM_POLICY_DEFAULT_INTERVAL
    max_calls_per_run: int = LLM_POLICY_DEFAULT_MAX_CALLS
    provider_id: str | None = None
    model: str | None = None


@dataclass(frozen=True)
class LlmForceDecision:
    """一步决策的结果。

    ``used_llm`` 是这一步真的问了模型；``fallback`` 是没听模型的（失败或已降级，
    按规则算）；两者都是 False 表示沿用上一次决策的力。后面几个字段只在
    ``used_llm`` 为真时有值，原样写进这一步的审计行。``audit_ids`` 例外：
    这一步只要问过模型（成败不论）就带着对应的托管调用记录行号。
    """

    action: tuple[float, float]
    used_llm: bool
    fallback: bool
    state: LlmPolicyState
    clamped: bool = False
    original: tuple[float, float] | None = None
    provider_id: str | None = None
    model: str | None = None
    prompt_tokens: int = 0
    completion_tokens: int = 0
    raw: str | None = None
    audit_ids: tuple[int, ...] = ()
    # 这一步为什么没听模型的（llm_failures.reason 的形状）；没回落时为 None。
    # 以前只有一个 fallback: true，事后分不清是配额、Key、网络还是厂商拒绝。
    fallback_reason: dict[str, Any] | None = None


def create_policy_state() -> LlmPolicyState:
    return LlmPolicyState()


def clamp_interval(interval: float) -> int:
    """把间隔收敛到 1..20 的整数；非法值回落默认（与 JS ``Math.round`` 同向）。"""
    value = float(interval)
    if not math.isfinite(value):
        return LLM_POLICY_DEFAULT_INTERVAL
    rounded = int(math.floor(value + 0.5))
    return min(LLM_POLICY_MAX_INTERVAL, max(LLM_POLICY_MIN_INTERVAL, rounded))


def llm_call_budget(
    max_steps: float, interval: float, hard_cap: int = LLM_POLICY_DEFAULT_MAX_CALLS
) -> int:
    """一个 run 的调用预算 = ceil(maxSteps / N)，封顶 hardCap（默认 60）。"""
    steps = math.floor(max_steps) if math.isfinite(max_steps) and max_steps > 0 else 0
    if steps <= 0:
        return 0
    cap = (
        math.floor(hard_cap)
        if math.isfinite(hard_cap) and hard_cap > 0
        else LLM_POLICY_DEFAULT_MAX_CALLS
    )
    return min(cap, max(1, math.ceil(steps / clamp_interval(interval))))


def should_decide_with_llm(step: int, interval: float, state: LlmPolicyState) -> bool:
    """这一步要不要重新问模型。已降级 / 预算耗尽时返回 True（让调用方走回落分支）。"""
    if state.degraded_at_step is not None or state.budget_exhausted:
        return True
    if not math.isfinite(step) or step <= 0:
        return True
    if state.last_decision_step < 0:
        return True
    return step - state.last_decision_step >= clamp_interval(interval)


def _fallback_force(observation: Mapping[str, Any], force_limit: float) -> tuple[float, float]:
    return compute_rule_force("proportional", observation, force_limit)


def _degraded_state(
    state: LlmPolicyState,
    step: int,
    extra: dict[str, Any] | None = None,
) -> LlmPolicyState:
    return replace(
        state,
        **(extra or {}),
        last_decision_step=step,
        fallback_steps=state.fallback_steps + 1,
        degraded_at_step=state.degraded_at_step if state.degraded_at_step is not None else step,
    )


async def decide_llm_force(
    *,
    observation: Mapping[str, Any],
    force_limit: float,
    step: int,
    max_steps: int,
    last_step: Mapping[str, Any] | None,
    config: LlmPolicyConfig,
    state: LlmPolicyState,
    invoke: LlmInvoke,
) -> LlmForceDecision:
    """算这一步的力。

    顺序：已降级 → 非决策步复用 → 预算检查 → 出网 → 失败计数 / 冷却降级。
    """
    interval = clamp_interval(config.decision_interval)

    # 已经降级：余下每一步都用 proportional，不再碰 LLM
    if state.degraded_at_step is not None:
        return LlmForceDecision(
            action=_fallback_force(observation, force_limit),
            used_llm=False,
            fallback=True,
            state=replace(
                state,
                last_decision_step=step,
                fallback_steps=state.fallback_steps + 1,
            ),
            fallback_reason=llm_failures.reason(
                llm_failures.FailureKind.BUDGET_EXHAUSTED
                if state.budget_exhausted
                else llm_failures.FailureKind.DEGRADED,
                message=(
                    "本局模型调用预算已用完，余下每一步按规则策略算"
                    if state.budget_exhausted
                    else "连续几次没问成模型，本局余下每一步按规则策略算"
                ),
            ),
        )

    # 非决策步：复用上一次成功决策的力；还没有动作可复用时用 proportional 顶上
    if not should_decide_with_llm(step, interval, state):
        if state.last_action is not None:
            return LlmForceDecision(
                action=state.last_action,
                used_llm=False,
                fallback=False,
                state=state,
                provider_id=state.last_provider_id,
                model=state.last_model,
            )
        return LlmForceDecision(
            action=_fallback_force(observation, force_limit),
            used_llm=False,
            fallback=True,
            state=replace(state, fallback_steps=state.fallback_steps + 1),
            fallback_reason=state.last_failure
            or llm_failures.reason(
                llm_failures.FailureKind.DEGRADED,
                message="上一次没问成模型，又没有旧力可沿，按规则策略顶上",
            ),
        )

    max_calls = (
        math.floor(config.max_calls_per_run)
        if math.isfinite(config.max_calls_per_run) and config.max_calls_per_run > 0
        else LLM_POLICY_DEFAULT_MAX_CALLS
    )
    budget = min(max_calls, llm_call_budget(max_steps, interval))

    if state.llm_calls >= budget:
        return LlmForceDecision(
            action=_fallback_force(observation, force_limit),
            used_llm=False,
            fallback=True,
            state=_degraded_state(state, step, {"budget_exhausted": True}),
            fallback_reason=llm_failures.reason(
                llm_failures.FailureKind.BUDGET_EXHAUSTED,
                message=f"本局模型调用预算 {budget} 次已用完，按规则策略算",
            ),
        )

    snapshot = build_decision_snapshot(observation, last_step, force_limit)
    proposal = await propose_force_action(snapshot, force_limit, invoke)

    if not proposal.ok:
        consecutive_failures = state.consecutive_failures + 1
        # 这一步为什么没听模型：出网层给的结构化原因（配额 / Key / 网络 / 厂商 / 解析）；
        # 出网层没给就用它那句可读原因兜底，不再只有一个 fallback: true
        failure_reason = (
            dict(proposal.failure)
            if proposal.failure is not None
            else llm_failures.reason(
                llm_failures.FailureKind.NETWORK_OTHER, message=proposal.error
            )
        )
        # 冷却期属于「现在就没法问」，立刻降级；后端没有冷却机制，这条分支留给移植口径
        cooldown = "冷却" in (proposal.error or "")
        # 冷却拦截没有真的出网，不占调用预算；真实失败尝试要计入额度 / 成本
        call_increment = 0 if cooldown else 1
        if cooldown or consecutive_failures >= LLM_POLICY_MAX_FAILURES:
            return LlmForceDecision(
                action=_fallback_force(observation, force_limit),
                used_llm=False,
                fallback=True,
                state=_degraded_state(
                    state,
                    step,
                    {
                        "consecutive_failures": consecutive_failures,
                        "llm_calls": state.llm_calls + call_increment,
                        "last_failure": failure_reason,
                    },
                ),
                # 问是问过了：失败的几次尝试也留得下调用记录行号
                audit_ids=proposal.audit_ids,
                fallback_reason=failure_reason,
            )
        last_action = state.last_action
        return LlmForceDecision(
            action=last_action
            if last_action is not None
            else _fallback_force(observation, force_limit),
            used_llm=False,
            fallback=True,
            state=replace(
                state,
                consecutive_failures=consecutive_failures,
                last_decision_step=step,
                fallback_steps=state.fallback_steps + 1,
                llm_calls=state.llm_calls + call_increment,
                last_failure=failure_reason,
            ),
            # 沿用的是上一次模型出的力，就写那一次的模型；换规则顶上则没有模型可写
            provider_id=state.last_provider_id if last_action is not None else None,
            model=state.last_model if last_action is not None else None,
            audit_ids=proposal.audit_ids,
            fallback_reason=failure_reason,
        )

    return LlmForceDecision(
        action=(proposal.force_x, proposal.force_z),
        used_llm=True,
        fallback=False,
        state=replace(
            state,
            last_action=(proposal.force_x, proposal.force_z),
            last_decision_step=step,
            llm_calls=state.llm_calls + 1,
            prompt_tokens=state.prompt_tokens + proposal.prompt_tokens,
            completion_tokens=state.completion_tokens + proposal.completion_tokens,
            clamped_actions=state.clamped_actions + (1 if proposal.clamped else 0),
            consecutive_failures=0,
            last_provider_id=proposal.provider_id,
            last_model=proposal.model,
            last_failure=None,
        ),
        clamped=proposal.clamped,
        original=proposal.original,
        provider_id=proposal.provider_id,
        model=proposal.model,
        prompt_tokens=proposal.prompt_tokens,
        completion_tokens=proposal.completion_tokens,
        raw=proposal.raw,
        audit_ids=proposal.audit_ids,
    )
