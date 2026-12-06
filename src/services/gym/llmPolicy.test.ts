/**
 * LLM 策略适配器的回归网。
 *
 * 盯四件事：每 N 步决策、非决策步复用、预算耗尽 / 连续失败 / 冷却回落、
 * 以及成功时 token 与 clamped 的累计。出网口全程用替身，不跑网络。
 */
import { describe, expect, it, vi } from 'vitest'
import type { GymObservation } from '@/services/api/gymWorkbench'
import {
  createLlmPolicyState,
  decideLlmForce,
  llmCallBudget,
  LLM_POLICY_DEFAULT_MAX_CALLS,
  LLM_POLICY_MAX_FAILURES,
  shouldDecideWithLlm,
  type LlmPolicyConfig,
  type LlmPolicyState,
} from './llmPolicy'

const observation: GymObservation = {
  agent: { uuid: 'agent-1', position: { x: 0, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
  objects: [],
  target: { x: 10, z: 0 },
  step: 0,
  maxSteps: 20,
  distance: 10,
}

const invokeOk = (content = '{"forceX": 5, "forceZ": 0}', usage?: {
  promptTokens?: number
  completionTokens?: number
}) => vi.fn(async () => ({ ok: true, content, ...(usage ? { usage } : {}) }))

const makeConfig = (overrides: Partial<LlmPolicyConfig> = {}): LlmPolicyConfig => ({
  decisionInterval: 5,
  maxCallsPerRun: LLM_POLICY_DEFAULT_MAX_CALLS,
  invoke: invokeOk(),
  ...overrides,
})

const makeInput = (overrides: Partial<Parameters<typeof decideLlmForce>[0]> = {}) => ({
  observation,
  forceLimit: 10,
  step: 0,
  maxSteps: 20,
  lastStep: null,
  config: makeConfig(),
  state: createLlmPolicyState(),
  ...overrides,
})

describe('createLlmPolicyState / shouldDecideWithLlm / llmCallBudget', () => {
  it('初始状态：无动作、未决策、没有降级或预算耗尽', () => {
    expect(createLlmPolicyState()).toEqual({
      lastAction: null,
      lastDecisionStep: -1,
      lastProvider: null,
      lastModel: null,
      llmCalls: 0,
      promptTokens: 0,
      completionTokens: 0,
      fallbackSteps: 0,
      clampedActions: 0,
      consecutiveFailures: 0,
      degradedAtStep: null,
      budgetExhausted: false,
    })
  })

  it('第 0 步必须决策；之后每 N 步一次', () => {
    const state = { ...createLlmPolicyState(), lastDecisionStep: 0 }
    expect(shouldDecideWithLlm(0, 5, state)).toBe(true)
    expect(shouldDecideWithLlm(1, 5, state)).toBe(false)
    expect(shouldDecideWithLlm(4, 5, state)).toBe(false)
    expect(shouldDecideWithLlm(5, 5, state)).toBe(true)
  })

  it('间隔非法时收敛到 1..20', () => {
    const state = { ...createLlmPolicyState(), lastDecisionStep: 0 }
    expect(shouldDecideWithLlm(1, 0, state)).toBe(true)
    expect(shouldDecideWithLlm(20, 100, state)).toBe(true)
  })

  it('预算 = ceil(maxSteps / N)，封顶 60', () => {
    expect(llmCallBudget(300, 5)).toBe(60)
    expect(llmCallBudget(10, 5)).toBe(2)
    expect(llmCallBudget(0, 5)).toBe(0)
    expect(llmCallBudget(10000, 1)).toBe(60)
    expect(llmCallBudget(10, 2, 3)).toBe(3)
  })
})

describe('decideLlmForce', () => {
  it('决策步成功：更新动作、调用数、token 与 lastDecisionStep', async () => {
    const invoke = invokeOk('{"forceX": 5, "forceZ": 0}', {
      promptTokens: 12,
      completionTokens: 4,
    })
    const result = await decideLlmForce(
      makeInput({ config: makeConfig({ invoke }) }),
    )

    expect(result.usedLlm).toBe(true)
    expect(result.fallback).toBe(false)
    expect(result.action).toEqual({ forceX: 5, forceZ: 0 })
    expect(result.state.llmCalls).toBe(1)
    expect(result.state.promptTokens).toBe(12)
    expect(result.state.completionTokens).toBe(4)
    expect(result.state.lastDecisionStep).toBe(0)
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('非决策步复用上一次的力，不再出网', async () => {
    const invoke = invokeOk()
    const state: LlmPolicyState = {
      ...createLlmPolicyState(),
      lastAction: { forceX: 3, forceZ: 1 },
      lastDecisionStep: 0,
    }
    const result = await decideLlmForce(
      makeInput({ step: 1, state, config: makeConfig({ invoke }) }),
    )

    expect(result.usedLlm).toBe(false)
    expect(result.fallback).toBe(false)
    expect(result.action).toEqual({ forceX: 3, forceZ: 1 })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('超安全上限的提议被夹回，clampedActions 累计', async () => {
    // 力上限 10 → 安全线 8；提议 (20, 0) 会被等比缩回
    const invoke = invokeOk('{"forceX": 20, "forceZ": 0}')
    const result = await decideLlmForce(makeInput({ config: makeConfig({ invoke }) }))

    expect(result.state.clampedActions).toBe(1)
    expect(Math.hypot(result.action.forceX, result.action.forceZ)).toBeCloseTo(8, 6)
  })

  it(`连续失败 ${LLM_POLICY_MAX_FAILURES} 次后降级，余下全部 proportional`, async () => {
    const invoke = vi.fn(async () => ({ ok: false, content: '', error: '模型返回空内容' }))
    const config = makeConfig({ invoke, decisionInterval: 1 })
    let state = createLlmPolicyState()

    const first = await decideLlmForce(makeInput({ step: 0, config, state }))
    state = first.state
    expect(state.degradedAtStep).toBeNull()
    expect(first.fallback).toBe(true)

    const second = await decideLlmForce(makeInput({ step: 1, config, state }))
    state = second.state
    expect(state.degradedAtStep).toBeNull()

    const third = await decideLlmForce(makeInput({ step: 2, config, state }))
    state = third.state
    expect(state.degradedAtStep).toBe(2)

    const callsBefore = invoke.mock.calls.length
    const fourth = await decideLlmForce(makeInput({ step: 3, config, state }))
    expect(fourth.usedLlm).toBe(false)
    expect(fourth.fallback).toBe(true)
    // 比例控制：min(10×0.8, 10×2) = 8
    expect(Math.hypot(fourth.action.forceX, fourth.action.forceZ)).toBeCloseTo(8, 6)
    expect(invoke.mock.calls.length).toBe(callsBefore)
  })

  it('命中冷却：当步立刻降级，不等连续失败', async () => {
    const invoke = vi.fn(async () => ({
      ok: false,
      content: '',
      error: '冷却中（还需 5 秒）',
    }))
    const result = await decideLlmForce(makeInput({ config: makeConfig({ invoke }) }))

    expect(result.fallback).toBe(true)
    expect(result.state.degradedAtStep).toBe(0)
    expect(result.state.consecutiveFailures).toBe(1)
  })

  it('预算耗尽：标 budgetExhausted 并回落 proportional', async () => {
    const invoke = invokeOk()
    const config = makeConfig({ invoke, decisionInterval: 5, maxCallsPerRun: 1 })
    const first = await decideLlmForce(makeInput({ config }))
    expect(first.state.llmCalls).toBe(1)

    // 预算 = min(1, ceil(20/5)=4) = 1；下一步决策时已耗尽
    const second = await decideLlmForce(
      makeInput({ step: 5, config, state: first.state }),
    )
    expect(second.fallback).toBe(true)
    expect(second.state.budgetExhausted).toBe(true)
    expect(second.state.degradedAtStep).toBe(5)
    expect(Math.hypot(second.action.forceX, second.action.forceZ)).toBeCloseTo(8, 6)
  })

  it('出网口抛异常也不炸穿，按失败回落', async () => {
    const invoke = vi.fn(async () => {
      throw new Error('网络断了')
    })
    const result = await decideLlmForce(makeInput({ config: makeConfig({ invoke }) }))

    expect(result.fallback).toBe(true)
    expect(result.state.consecutiveFailures).toBe(1)
  })
})

describe('decideLlmForce · 写进审计行的留档', () => {
  const fail = () => vi.fn(async () => ({ ok: false, content: '', error: '模型返回空内容' }))
  const named = { provider: 'minimax', model: 'stub-model' }

  it('问模型的那一步带模型、是否收窄与收窄前的力、用量、原话、提示词版本', async () => {
    // 力上限 10 → 安全线 8；提议 (20, 0) 会被等比缩回
    const invoke = invokeOk('{"forceX": 20, "forceZ": 0}', {
      promptTokens: 31,
      completionTokens: 7,
    })
    const result = await decideLlmForce(
      makeInput({ config: makeConfig({ invoke, ...named }) }),
    )

    expect(result).toMatchObject({
      usedLlm: true,
      provider: 'minimax',
      model: 'stub-model',
      clamped: true,
      original: { forceX: 20, forceZ: 0 },
      promptTokens: 31,
      completionTokens: 7,
      raw: '{"forceX": 20, "forceZ": 0}',
      promptVersion: expect.stringMatching(/^force-decision@/),
    })
    expect(result.state).toMatchObject({ lastProvider: 'minimax', lastModel: 'stub-model' })
  })

  it('没要模型名就不编：留档里没有 provider / model', async () => {
    const result = await decideLlmForce(makeInput())

    expect(result.usedLlm).toBe(true)
    expect(result).not.toHaveProperty('provider')
    expect(result).not.toHaveProperty('model')
  })

  it('沿用上一次决策的力：写得出那一次的模型，不带这一步没有的用量与原话', async () => {
    const first = await decideLlmForce(makeInput({ config: makeConfig({ ...named }) }))
    const reused = await decideLlmForce(
      makeInput({ step: 1, state: first.state, config: makeConfig({ ...named }) }),
    )

    expect(reused).toMatchObject({
      usedLlm: false,
      fallback: false,
      provider: 'minimax',
      model: 'stub-model',
    })
    expect(reused).not.toHaveProperty('clamped')
    expect(reused).not.toHaveProperty('raw')
  })

  it('模型失败后沿用它的力，仍写那一次的模型；换规则顶上则没有模型可写', async () => {
    const first = await decideLlmForce(makeInput({ config: makeConfig({ ...named }) }))
    const kept = await decideLlmForce(
      makeInput({ step: 1, state: first.state, config: makeConfig({ invoke: fail(), decisionInterval: 1, ...named }) }),
    )
    expect(kept.fallback).toBe(true)
    expect(kept).toMatchObject({ provider: 'minimax', model: 'stub-model' })
    expect(kept).not.toHaveProperty('raw')

    // 还没有模型出的力可沿用：规则顶上，不写模型
    const rule = await decideLlmForce(makeInput({ config: makeConfig({ invoke: fail(), ...named }) }))
    expect(rule.fallback).toBe(true)
    expect(rule).not.toHaveProperty('provider')
    expect(rule).not.toHaveProperty('model')
  })

  it('问过模型就带调用记录行号：成功的、失败后沿用的、规则顶上的都带；没问模型的步不带', async () => {
    const failWithRecord = () =>
      vi.fn(async () => ({
        ok: false as const,
        content: '',
        error: '厂商服务出错',
        auditIds: [13],
      }))
    const okWithRecord = () =>
      vi.fn(async () => ({
        ok: true as const,
        content: '{"forceX": 5, "forceZ": 0}',
        providerId: 'minimax',
        model: 'stub-model',
        auditIds: [12],
      }))

    const first = await decideLlmForce(
      makeInput({ config: makeConfig({ invoke: okWithRecord(), ...named }) }),
    )
    expect(first.usedLlm).toBe(true)
    expect(first.auditIds).toEqual([12])

    // 沿用上一次的力：这一步没有重新问模型，没有新的行号
    const reused = await decideLlmForce(
      makeInput({ step: 1, state: first.state, config: makeConfig({ ...named }) }),
    )
    expect(reused).not.toHaveProperty('auditIds')

    // 失败后沿用模型上一次的力：这一步问过了，带着失败那次的行号
    const kept = await decideLlmForce(
      makeInput({
        step: 5,
        state: reused.state,
        config: makeConfig({ invoke: failWithRecord(), ...named }),
      }),
    )
    expect(kept.fallback).toBe(true)
    expect(kept.auditIds).toEqual([13])

    // 还没有模型出的力可沿用：规则顶上，同样问过了
    const rule = await decideLlmForce(
      makeInput({ config: makeConfig({ invoke: failWithRecord(), ...named }) }),
    )
    expect(rule.fallback).toBe(true)
    expect(rule.auditIds).toEqual([13])

    // 预算耗尽的那一步没有出网，也就没有行号
    const limited = makeConfig({
      invoke: okWithRecord(),
      decisionInterval: 5,
      maxCallsPerRun: 1,
      ...named,
    })
    const spent = await decideLlmForce(makeInput({ config: limited }))
    const exhausted = await decideLlmForce(makeInput({ step: 5, config: limited, state: spent.state }))
    expect(exhausted.state.budgetExhausted).toBe(true)
    expect(exhausted).not.toHaveProperty('auditIds')
  })
})
