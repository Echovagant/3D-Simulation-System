"""LLM 力策略的纯函数移植：解析、夹取、间隔、预算与降级回落。

不联网、不碰 Key：出网口是测试注入的替身。
"""

import asyncio
import hashlib
import math
import re
from pathlib import Path

import pytest

from app.services import gym_llm_policy as policy

BACKEND_DIR = Path(__file__).resolve().parent.parent


def _observation(
    position: tuple[float, float, float] = (0.0, 0.5, 0.0),
    target: tuple[float, float] = (2.0, 0.0),
    *,
    step: int = 0,
    max_steps: int = 10,
    with_agent: bool = True,
):
    agent = (
        {
            "uuid": "agent",
            "position": {"x": position[0], "y": position[1], "z": position[2]},
            "velocity": {"x": 0.0, "y": 0.0, "z": 0.0},
        }
        if with_agent
        else None
    )
    return {
        "agent": agent,
        "agents": [],
        "objects": [],
        "target": {"x": target[0], "z": target[1]},
        "step": step,
        "maxSteps": max_steps,
        "distance": math.hypot(target[0] - position[0], target[1] - position[2]),
    }


def _invoke(content: str, prompt: int = 10, completion: int = 5):
    calls: list[tuple[list[dict[str, str]], int]] = []

    async def invoke(messages, max_tokens):  # noqa: ANN001, ANN202
        calls.append((messages, max_tokens))
        return policy.LlmInvokeResult(
            content=content, prompt_tokens=prompt, completion_tokens=completion
        )

    invoke.calls = calls  # type: ignore[attr-defined]
    return invoke


def _failing_invoke(message: str = "boom"):
    async def invoke(messages, max_tokens):  # noqa: ANN001, ANN202
        raise RuntimeError(message)

    return invoke


# --------------------------------------------------------------------------
# 规则策略
# --------------------------------------------------------------------------


def test_constant_policy_uses_half_of_force_limit():
    force_x, force_z = policy.compute_rule_force("constant", _observation(), 10.0)
    assert force_x == 5.0
    assert force_z == 0.0


def test_proportional_policy_uses_gain_times_distance():
    force_x, force_z = policy.compute_rule_force("proportional", _observation(), 10.0)
    assert force_x == 4.0
    assert force_z == 0.0


def test_proportional_policy_caps_at_eighty_percent():
    obs = _observation(position=(0.0, 0.5, 0.0), target=(100.0, 0.0))
    force_x, _ = policy.compute_rule_force("proportional", obs, 10.0)
    assert force_x == 8.0


def test_rule_force_is_zero_without_agent_or_at_target():
    assert policy.compute_rule_force("constant", _observation(with_agent=False), 10.0) == (0.0, 0.0)
    at_target = _observation(position=(2.0, 0.5, 0.0), target=(2.0, 0.0))
    assert policy.compute_rule_force("proportional", at_target, 10.0) == (0.0, 0.0)


# --------------------------------------------------------------------------
# 解析与夹取
# --------------------------------------------------------------------------


def test_parse_plain_json():
    proposal = policy.parse_force_proposal('{"forceX": 3, "forceZ": 4}', 10.0)
    assert proposal.ok
    assert (proposal.force_x, proposal.force_z) == (3.0, 4.0)
    assert proposal.clamped is False


def test_parse_clamps_to_eighty_percent_of_limit():
    proposal = policy.parse_force_proposal('{"forceX": 3, "forceZ": 4}', 5.0)
    assert proposal.ok
    assert proposal.clamped is True
    # 模长 5 → 缩到 4（0.8 × 5），方向不变
    assert (proposal.force_x, proposal.force_z) == (2.4, 3.2)
    assert proposal.original == (3.0, 4.0)


def test_parse_accepts_markdown_fence_and_prose():
    fenced = policy.parse_force_proposal('```json\n{"forceX": 1, "forceZ": 0}\n```', 10.0)
    assert fenced.ok and (fenced.force_x, fenced.force_z) == (1.0, 0.0)

    prose = policy.parse_force_proposal('好的，结果是 {"forceX": 2, "forceZ": -2} 请查收', 10.0)
    assert prose.ok and (prose.force_x, prose.force_z) == (2.0, -2.0)


def test_parse_accepts_numeric_strings_and_rounds_to_four_decimals():
    proposal = policy.parse_force_proposal('{"forceX": "1.23456", "forceZ": "-1"}', 30.0)
    assert proposal.ok
    assert (proposal.force_x, proposal.force_z) == (1.2346, -1.0)


def test_parse_rejects_non_json_and_non_finite():
    assert not policy.parse_force_proposal("没有 JSON", 10.0).ok
    assert not policy.parse_force_proposal('{"forceX": "Infinity", "forceZ": 0}', 10.0).ok
    assert not policy.parse_force_proposal('{"forceX": true, "forceZ": 0}', 10.0).ok
    assert not policy.parse_force_proposal('{"forceX": 1}', 10.0).ok
    assert not policy.parse_force_proposal('{"forceX": 1, "forceZ": 0}', 0.0).ok


def test_parse_never_raises_on_garbage():
    for content in ("", "{[", '{"forceX": NaN}', "```json", "null"):
        result = policy.parse_force_proposal(content, 10.0)
        assert isinstance(result.ok, bool)


# --------------------------------------------------------------------------
# 间隔、预算与决策时机
# --------------------------------------------------------------------------


def test_clamp_interval():
    assert policy.clamp_interval(0) == 1
    assert policy.clamp_interval(99) == 20
    assert policy.clamp_interval(5) == 5
    assert policy.clamp_interval(float("nan")) == policy.LLM_POLICY_DEFAULT_INTERVAL


def test_call_budget_is_ceil_and_capped():
    assert policy.llm_call_budget(10, 5) == 2
    assert policy.llm_call_budget(10, 1) == 10
    assert policy.llm_call_budget(1000, 1) == 60
    assert policy.llm_call_budget(0, 5) == 0


def test_should_decide_with_llm():
    fresh = policy.create_policy_state()
    assert policy.should_decide_with_llm(0, 5, fresh) is True
    decided = policy.LlmPolicyState(last_decision_step=0)
    assert policy.should_decide_with_llm(4, 5, decided) is False
    assert policy.should_decide_with_llm(5, 5, decided) is True
    degraded = policy.LlmPolicyState(degraded_at_step=2)
    assert policy.should_decide_with_llm(3, 5, degraded) is True


# --------------------------------------------------------------------------
# 状态机：决策 / 复用 / 降级 / 预算
# --------------------------------------------------------------------------


def test_decision_then_reuse_until_interval():
    invoke = _invoke('{"forceX": 2, "forceZ": 0}')
    config = policy.LlmPolicyConfig(decision_interval=5)
    state = policy.create_policy_state()

    first = asyncio.run(
        policy.decide_llm_force(
            observation=_observation(),
            force_limit=10.0,
            step=0,
            max_steps=10,
            last_step=None,
            config=config,
            state=state,
            invoke=invoke,
        )
    )
    assert first.used_llm is True
    assert first.action == (2.0, 0.0)
    assert first.state.llm_calls == 1
    assert first.state.prompt_tokens == 10

    second = asyncio.run(
        policy.decide_llm_force(
            observation=_observation(step=1),
            force_limit=10.0,
            step=1,
            max_steps=10,
            last_step=None,
            config=config,
            state=first.state,
            invoke=invoke,
        )
    )
    assert second.used_llm is False
    assert second.fallback is False
    assert second.action == (2.0, 0.0)
    assert second.state.llm_calls == 1
    assert len(invoke.calls) == 1  # type: ignore[attr-defined]

    third = asyncio.run(
        policy.decide_llm_force(
            observation=_observation(step=5),
            force_limit=10.0,
            step=5,
            max_steps=10,
            last_step=None,
            config=config,
            state=second.state,
            invoke=invoke,
        )
    )
    assert third.used_llm is True
    assert len(invoke.calls) == 2  # type: ignore[attr-defined]


def test_three_consecutive_failures_degrade_to_proportional():
    config = policy.LlmPolicyConfig(decision_interval=1)
    state = policy.create_policy_state()
    decision = None

    for step in range(3):
        decision = asyncio.run(
            policy.decide_llm_force(
                observation=_observation(step=step),
                force_limit=10.0,
                step=step,
                max_steps=10,
                last_step=None,
                config=config,
                state=state,
                invoke=_failing_invoke(),
            )
        )
        state = decision.state

    assert decision is not None
    assert state.consecutive_failures == 3
    assert state.degraded_at_step == 2
    assert state.llm_calls == 3
    assert decision.used_llm is False
    assert decision.fallback is True
    # 降级后走 proportional：距离 2m、上限 10N → 4N
    assert decision.action == (4.0, 0.0)


def test_cooldown_degrades_immediately_without_counting_a_call():
    config = policy.LlmPolicyConfig(decision_interval=1)
    decision = asyncio.run(
        policy.decide_llm_force(
            observation=_observation(),
            force_limit=10.0,
            step=0,
            max_steps=10,
            last_step=None,
            config=config,
            state=policy.create_policy_state(),
            invoke=_failing_invoke("请求冷却中"),
        )
    )
    assert decision.state.degraded_at_step == 0
    assert decision.state.llm_calls == 0
    assert decision.fallback is True


def test_budget_exhaustion_degrades():
    invoke = _invoke('{"forceX": 2, "forceZ": 0}')
    config = policy.LlmPolicyConfig(decision_interval=1, max_calls_per_run=2)
    state = policy.create_policy_state()

    for step in range(2):
        decision = asyncio.run(
            policy.decide_llm_force(
                observation=_observation(step=step),
                force_limit=10.0,
                step=step,
                max_steps=10,
                last_step=None,
                config=config,
                state=state,
                invoke=invoke,
            )
        )
        state = decision.state

    exhausted = asyncio.run(
        policy.decide_llm_force(
            observation=_observation(step=2),
            force_limit=10.0,
            step=2,
            max_steps=10,
            last_step=None,
            config=config,
            state=state,
            invoke=invoke,
        )
    )
    assert exhausted.used_llm is False
    assert exhausted.state.budget_exhausted is True
    assert exhausted.state.llm_calls == 2
    assert len(invoke.calls) == 2  # type: ignore[attr-defined]


def test_clamped_actions_are_counted():
    invoke = _invoke('{"forceX": 100, "forceZ": 0}')
    decision = asyncio.run(
        policy.decide_llm_force(
            observation=_observation(),
            force_limit=10.0,
            step=0,
            max_steps=10,
            last_step=None,
            config=policy.LlmPolicyConfig(decision_interval=5),
            state=policy.create_policy_state(),
            invoke=invoke,
        )
    )
    assert decision.state.clamped_actions == 1
    assert decision.action == (8.0, 0.0)


def test_degraded_state_falls_back_every_step():
    state = policy.create_policy_state()
    state.degraded_at_step = 2
    decision = asyncio.run(
        policy.decide_llm_force(
            observation=_observation(),
            force_limit=10.0,
            step=3,
            max_steps=10,
            last_step=None,
            config=policy.LlmPolicyConfig(decision_interval=5),
            state=state,
            invoke=_failing_invoke(),
        )
    )
    assert decision.fallback is True
    assert decision.state.fallback_steps == 1
    assert decision.action == (4.0, 0.0)


def test_propose_returns_readable_error_on_invoke_exception():
    result = asyncio.run(
        policy.propose_force_action(
            policy.build_decision_snapshot(_observation(), None, 10.0),
            10.0,
            _failing_invoke("upstream down"),
        )
    )
    assert result.ok is False
    assert "upstream down" in (result.error or "")


def test_snapshot_payload_carries_safe_limit_and_step():
    snapshot = policy.build_decision_snapshot(_observation(step=3, max_steps=9), None, 10.0)
    payload = policy.snapshot_to_payload(snapshot)
    assert payload["safe_force_limit"] == 8.0
    assert payload["step"] == 3
    assert payload["max_steps"] == 9
    assert payload["agent_position"] == {"x": 0.0, "y": 0.5, "z": 0.0}


# --------------------------------------------------------------------------
# 留档：这一步的力是谁定的
# --------------------------------------------------------------------------


def _decide(step: int, state, invoke, max_steps: int = 10):  # noqa: ANN001, ANN202
    return asyncio.run(
        policy.decide_llm_force(
            observation=_observation(step=step, max_steps=max_steps),
            force_limit=30.0,
            step=step,
            max_steps=max_steps,
            last_step=None,
            config=policy.LlmPolicyConfig(decision_interval=5),
            state=state,
            invoke=invoke,
        )
    )


def test_decision_carries_which_model_made_the_force():
    """问模型的那一步带模型、原话与用量；沿用它的下一步写得出「这个力是谁定的」。"""

    async def invoke(messages, max_tokens):  # noqa: ANN001, ANN202
        return policy.LlmInvokeResult(
            content='{"forceX": 40, "forceZ": 0}',
            prompt_tokens=12,
            completion_tokens=5,
            provider_id="deepseek",
            model="stub-model",
        )

    asked = _decide(0, policy.create_policy_state(), invoke)
    assert (asked.used_llm, asked.fallback, asked.clamped) == (True, False, True)
    assert (asked.provider_id, asked.model) == ("deepseek", "stub-model")
    assert asked.original == (40.0, 0.0)
    assert (asked.prompt_tokens, asked.completion_tokens) == (12, 5)
    assert asked.raw == '{"forceX": 40, "forceZ": 0}'

    reused = _decide(1, asked.state, invoke)
    assert (reused.used_llm, reused.fallback) == (False, False)
    assert (reused.provider_id, reused.model) == ("deepseek", "stub-model")
    # 这一步没有新的用量与原话
    assert (reused.prompt_tokens, reused.completion_tokens, reused.raw) == (0, 0, None)


def test_failed_call_cites_the_model_only_when_keeping_its_force():
    """失败后沿用上一次模型出的力，就写那一次的模型；换规则顶上则没有模型可写。"""

    async def ok_invoke(messages, max_tokens):  # noqa: ANN001, ANN202
        return policy.LlmInvokeResult(content='{"forceX": 2, "forceZ": 0}', model="stub-model")

    asked = _decide(0, policy.create_policy_state(), ok_invoke)
    assert asked.model == "stub-model"

    kept = _decide(5, asked.state, _failing_invoke("down"))
    assert (kept.used_llm, kept.fallback) == (False, True)
    assert kept.action == asked.action
    assert kept.model == "stub-model"

    replaced = _decide(0, policy.create_policy_state(), _failing_invoke("down"))
    assert (replaced.used_llm, replaced.fallback) == (False, True)
    assert replaced.model is None and replaced.provider_id is None and replaced.raw is None


def test_proposal_keeps_the_call_record_ids():
    """问过模型就带着调用记录行号：解析成功、出网层报错、模型没给正文、原话解析不了，都留得住。"""

    def invoke(content: str, audit_ids: tuple[int, ...], error: str | None = None):
        async def call(messages, max_tokens):  # noqa: ANN001, ANN202
            return policy.LlmInvokeResult(content=content, audit_ids=audit_ids, error=error)

        return call

    snapshot = policy.build_decision_snapshot(_observation(), None, 30.0)

    ok = asyncio.run(
        policy.propose_force_action(snapshot, 30.0, invoke('{"forceX": 5, "forceZ": 0}', (7,)))
    )
    assert ok.ok and ok.audit_ids == (7,)

    vendor_down = asyncio.run(
        policy.propose_force_action(snapshot, 30.0, invoke("", (8, 9), "所有候选厂商都失败"))
    )
    assert not vendor_down.ok
    # 出网层给了原因就用它的：调用方看得出是厂商没答上，不是模型答了空
    assert vendor_down.error == "所有候选厂商都失败"
    assert vendor_down.audit_ids == (8, 9)

    empty = asyncio.run(policy.propose_force_action(snapshot, 30.0, invoke("", (10,))))
    assert not empty.ok and empty.error == "模型返回了空内容，可稍后重试"
    assert empty.audit_ids == (10,)

    garbage = asyncio.run(policy.propose_force_action(snapshot, 30.0, invoke("not json", (11,))))
    assert not garbage.ok and garbage.audit_ids == (11,)

    # 出网口自己抛了异常：连调用记录都还没写
    raised = asyncio.run(policy.propose_force_action(snapshot, 30.0, _failing_invoke("down")))
    assert not raised.ok and raised.audit_ids == ()


def test_decision_keeps_call_record_ids_whenever_the_model_was_asked():
    """真的问过模型才带调用记录行号：问成的、失败的、问到降级的都算；
    没问就按规则算的那几步（间隔内的回落、预算用完、降级之后的回落）不算。"""

    async def vendor_down(messages, max_tokens):  # noqa: ANN001, ANN202
        return policy.LlmInvokeResult(content="", error="所有候选厂商都失败", audit_ids=(21, 22))

    # 100 步 / 间隔 5 = 20 次预算，够连着问三次
    first = _decide(0, policy.create_policy_state(), vendor_down, max_steps=100)
    assert (first.used_llm, first.fallback) == (False, True)
    assert first.audit_ids == (21, 22)

    # 间隔内没问模型，也还没有模型的力可沿用：规则顶上，没有调用记录
    unasked = _decide(1, first.state, vendor_down, max_steps=100)
    assert (unasked.used_llm, unasked.fallback) == (False, True)
    assert unasked.audit_ids == ()

    second = _decide(5, unasked.state, vendor_down, max_steps=100)
    assert second.state.degraded_at_step is None
    assert second.audit_ids == (21, 22)

    # 连续第三次失败：从这一步起降级。这一次也是问过的
    third = _decide(10, second.state, vendor_down, max_steps=100)
    assert third.state.degraded_at_step == 10
    assert third.audit_ids == (21, 22)

    # 已经降级：后面每一步直接按规则算，不再问模型
    degraded = _decide(11, third.state, vendor_down, max_steps=100)
    assert (degraded.used_llm, degraded.fallback) == (False, True)
    assert degraded.audit_ids == ()

    # 预算用完同样不再问：10 步只有 2 次预算，第三次到了决策步也不再出网
    short_first = _decide(0, policy.create_policy_state(), vendor_down)
    short_second = _decide(5, short_first.state, vendor_down)
    exhausted = _decide(10, short_second.state, vendor_down)
    assert exhausted.state.budget_exhausted and exhausted.fallback
    assert exhausted.audit_ids == ()

    async def ok_invoke(messages, max_tokens):  # noqa: ANN001, ANN202
        return policy.LlmInvokeResult(
            content='{"forceX": 2, "forceZ": 0}', model="stub-model", audit_ids=(30,)
        )

    asked = _decide(0, policy.create_policy_state(), ok_invoke)
    assert asked.used_llm and asked.audit_ids == (30,)
    reused = _decide(1, asked.state, ok_invoke)
    assert not reused.used_llm and not reused.fallback and reused.audit_ids == ()


def test_prompt_is_the_same_text_as_the_browser_side():
    """这份提示词是从前端逐条移植的：两边正文必须一字不差，版本号才对得上。

    直接读前端源码里的模板字符串来比（仓库里没有前端源码时跳过，比如只带后端的镜像）。
    """
    source = BACKEND_DIR.parent / "src" / "services" / "llm" / "gymDecision.ts"
    if not source.exists():
        pytest.skip("仓库里没有前端源码，比不了")
    match = re.search(
        r"const FORCE_DECISION_SYSTEM_PROMPT = `([^`]*)`", source.read_text(encoding="utf-8")
    )
    assert match is not None, "前端源码里找不到 FORCE_DECISION_SYSTEM_PROMPT"

    browser_prompt = match.group(1).replace("\r\n", "\n")
    assert browser_prompt == policy.FORCE_DECISION_SYSTEM_PROMPT
    assert (
        policy.PROMPT_VERSION
        == "force-decision@" + hashlib.sha256(browser_prompt.encode("utf-8")).hexdigest()[:12]
    )
