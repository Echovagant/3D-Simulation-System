/**
 * 批量评测 runner 的并发 / 取消 / LLM 策略回归网。
 *
 * HTTP 层整体替身：这里只锁调度语义——并发有界、结果按输入顺序落位、
 * 取消后未开始作业记 canceled、LLM 决策按 N 步一次且指标进结果。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/api/gymWorkbench', () => ({
  createGymSession: vi.fn(),
  stepGymSession: vi.fn(),
  deleteGymSession: vi.fn(),
}))

import {
  evaluateTaskSuite,
  resolveGymEvalConcurrency,
} from './evaluate'
import {
  createGymSession,
  deleteGymSession,
  stepGymSession,
  type GymObservation,
  type GymSessionCreated,
  type GymStepResponse,
} from '@/services/api/gymWorkbench'
import type { GymTask, GymTaskSuite } from '@/stores/gymEvaluationStore'

const makeObservation = (overrides: Partial<GymObservation> = {}): GymObservation => ({
  agent: {
    uuid: 'agent-1',
    position: { x: 0, y: 1, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
  },
  objects: [],
  target: { x: 10, z: 0 },
  step: 0,
  maxSteps: 6,
  distance: 10,
  ...overrides,
})

const makeCreated = (sessionId: string): GymSessionCreated => ({
  sessionId,
  observation: makeObservation(),
  reward: 0,
  terminated: false,
  truncated: false,
  effectiveParams: {
    gravityY: -9.81,
    friction: null,
    restitution: null,
    dt: 1 / 60,
    steps: 240,
    trace: false,
    initialVelocityY: 0,
  },
  droppedParamKeys: [],
  defaultedParamKeys: [],
  forceLimit: 10,
})

const makeStep = (overrides: Partial<GymStepResponse> = {}): GymStepResponse => ({
  observation: makeObservation({ step: 1, distance: 2 }),
  reward: 1,
  terminated: false,
  truncated: false,
  info: {},
  ...overrides,
})

const makeTask = (overrides: Partial<GymTask> = {}): GymTask => ({
  id: 't1',
  name: '任务一',
  scene: { objects: [] },
  target: { x: 10, z: 0 },
  maxSteps: 1,
  ...overrides,
})

const makeSuite = (tasks: GymTask[]): GymTaskSuite => ({ id: 'suite-1', name: '并发套件', tasks })

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(deleteGymSession).mockResolvedValue(undefined)
})

describe('resolveGymEvalConcurrency', () => {
  it('默认 1，clamp 到 1..4，非法值回落到 1', () => {
    expect(resolveGymEvalConcurrency(undefined)).toBe(1)
    expect(resolveGymEvalConcurrency(0)).toBe(1)
    expect(resolveGymEvalConcurrency(9)).toBe(4)
    expect(resolveGymEvalConcurrency(2.4)).toBe(2)
    expect(resolveGymEvalConcurrency(Number.NaN)).toBe(1)
  })
})

describe('evaluateTaskSuite —— 并发池', () => {
  it('并发有界（≤2），结果仍按输入顺序落位', async () => {
    let sequence = 0
    let active = 0
    let maxActive = 0

    vi.mocked(createGymSession).mockImplementation(async () => {
      sequence += 1
      active += 1
      maxActive = Math.max(maxActive, active)
      // 会话号越大越慢：让完成顺序与输入顺序不一致
      await delay(sequence * 4)
      return makeCreated(`sess-${sequence}`)
    })
    vi.mocked(stepGymSession).mockImplementation(async () => {
      await delay(2)
      return makeStep()
    })
    vi.mocked(deleteGymSession).mockImplementation(async () => {
      active -= 1
    })

    const tasks = ['t1', 't2', 't3', 't4'].map((id) =>
      makeTask({ id, name: `任务 ${id}` }),
    )
    const evaluation = await evaluateTaskSuite({
      suite: makeSuite(tasks),
      policies: ['constant'],
      ownerToken: 'owner-1',
      concurrency: 2,
    })

    expect(maxActive).toBeLessThanOrEqual(2)
    expect(maxActive).toBeGreaterThan(1)
    expect(evaluation.results.map((result) => result.taskId)).toEqual([
      't1',
      't2',
      't3',
      't4',
    ])
    expect(deleteGymSession).toHaveBeenCalledTimes(4)
  })
})

describe('evaluateTaskSuite —— 取消', () => {
  it('开跑前已取消：不建会话，所有作业记 canceled', async () => {
    const controller = new AbortController()
    controller.abort()

    const evaluation = await evaluateTaskSuite({
      suite: makeSuite([makeTask({ id: 't1' }), makeTask({ id: 't2' })]),
      policies: ['constant'],
      ownerToken: 'owner-1',
      signal: controller.signal,
    })

    expect(createGymSession).not.toHaveBeenCalled()
    expect(evaluation.results).toHaveLength(2)
    for (const result of evaluation.results) {
      expect(result.canceled).toBe(true)
      expect(result.error).toBe('已取消')
      expect(result.steps).toBe(0)
    }
  })

  it('在途取消：当前步返回后停止，会话仍被清理，余下作业记 canceled', async () => {
    const controller = new AbortController()
    vi.mocked(createGymSession).mockResolvedValue(makeCreated('sess-1'))
    vi.mocked(stepGymSession).mockImplementation(async () => {
      await delay(20)
      return makeStep()
    })

    const pending = evaluateTaskSuite({
      suite: makeSuite([makeTask({ id: 't1', maxSteps: 5 }), makeTask({ id: 't2' })]),
      policies: ['constant'],
      ownerToken: 'owner-1',
      concurrency: 1,
      signal: controller.signal,
    })

    await delay(5)
    controller.abort()
    const evaluation = await pending

    expect(evaluation.results[0].canceled).toBe(true)
    expect(evaluation.results[0].error).toBe('已取消')
    expect(evaluation.results[0].steps).toBe(1)
    expect(deleteGymSession).toHaveBeenCalledWith('owner-1', 'sess-1')
    expect(evaluation.results[1].canceled).toBe(true)
    expect(evaluation.results[1].steps).toBe(0)
    expect(createGymSession).toHaveBeenCalledTimes(1)
  })
})

describe('evaluateTaskSuite —— LLM 策略', () => {
  it('每 N 步决策一次，指标写进结果', async () => {
    vi.mocked(createGymSession).mockResolvedValue(makeCreated('sess-1'))
    vi.mocked(stepGymSession).mockResolvedValue(makeStep())
    const invoke = vi.fn(async () => ({
      ok: true,
      content: '{"forceX": 5, "forceZ": 0}',
      usage: { promptTokens: 10, completionTokens: 5 },
    }))

    const evaluation = await evaluateTaskSuite({
      suite: makeSuite([makeTask({ id: 't1', maxSteps: 6 })]),
      policies: ['llm'],
      ownerToken: 'owner-1',
      llm: { decisionInterval: 2, invoke },
    })

    // 第 0/2/4 步决策：6 步共 3 次调用
    expect(invoke).toHaveBeenCalledTimes(3)
    const [result] = evaluation.results
    expect(result).toMatchObject({
      policyId: 'llm',
      steps: 6,
      llmCalls: 3,
      promptTokens: 30,
      completionTokens: 15,
      fallbackSteps: 0,
      fallbackRate: 0,
      clampedActions: 0,
      budgetExhausted: false,
      degradedAtStep: null,
      success: false,
    })
    // 每步都真的发了动作，且都没超过力上限
    const actions = vi.mocked(stepGymSession).mock.calls.map((call) => call[2])
    expect(actions).toHaveLength(6)
    for (const action of actions) {
      expect(Math.hypot(action.forceX, action.forceZ)).toBeLessThanOrEqual(10)
    }
  })

  it('LLM 连续失败后回落 proportional，最终仍能跑完并清理会话', async () => {
    vi.mocked(createGymSession).mockResolvedValue(makeCreated('sess-1'))
    vi.mocked(stepGymSession).mockResolvedValue(makeStep())
    const invoke = vi.fn(async () => ({ ok: false, content: '', error: '模型返回空内容' }))

    const evaluation = await evaluateTaskSuite({
      suite: makeSuite([makeTask({ id: 't1', maxSteps: 4 })]),
      policies: ['llm'],
      ownerToken: 'owner-1',
      llm: { decisionInterval: 1, invoke },
    })

    const [result] = evaluation.results
    expect(result.steps).toBe(4)
    // 连续 3 次失败尝试同样消耗额度/预算，所以计数是 3 而不是 0
    expect(result.llmCalls).toBe(3)
    expect(result.degradedAtStep).not.toBeNull()
    expect(result.fallbackSteps).toBe(4)
    expect(result.fallbackRate).toBe(1)
    expect(deleteGymSession).toHaveBeenCalledWith('owner-1', 'sess-1')
  })

  it('每一步的来源随动作送出去：问模型的带模型、收窄、用量、原话；沿用的写得出是哪个模型的力', async () => {
    vi.mocked(createGymSession).mockResolvedValue(makeCreated('sess-1'))
    vi.mocked(stepGymSession).mockResolvedValue(makeStep())
    // 40 N 超过安全线（力上限 10 × 0.8 = 8），实际发出去的是收窄之后的力
    const invoke = vi.fn(async () => ({
      ok: true,
      content: '{"forceX": 40, "forceZ": 0}',
      usage: { promptTokens: 31, completionTokens: 7 },
    }))

    await evaluateTaskSuite({
      suite: makeSuite([makeTask({ id: 't1', maxSteps: 6 })]),
      policies: ['llm'],
      ownerToken: 'owner-1',
      llm: { decisionInterval: 5, invoke, provider: 'minimax', model: 'stub-model' },
    })

    const calls = vi.mocked(stepGymSession).mock.calls
    const promptVersion = expect.stringMatching(/^force-decision@/)
    expect(calls[0][3]).toStrictEqual({
      kind: 'llm',
      policyId: 'llm',
      promptVersion,
      usedLlm: true,
      fallback: false,
      reused: false,
      providerId: 'minimax',
      model: 'stub-model',
      clamped: true,
      clampedFrom: { x: 40, z: 0 },
      promptTokens: 31,
      completionTokens: 7,
      raw: '{"forceX": 40, "forceZ": 0}',
    })
    // 发出去的是收窄之后的 8 N，不是模型说的 40 N
    expect(calls[0][2]).toStrictEqual({ forceX: 8, forceZ: 0 })
    // 第 1–4 步沿用第 0 步的力：没有这一步的用量与原话，但写得出是哪个模型出的
    const reused = {
      kind: 'llm',
      policyId: 'llm',
      promptVersion,
      usedLlm: false,
      fallback: false,
      reused: true,
      providerId: 'minimax',
      model: 'stub-model',
    }
    expect(calls.slice(1, 5).map((call) => call[3])).toStrictEqual([
      reused,
      reused,
      reused,
      reused,
    ])
    // 第 5 步又问了一次模型
    expect(calls[5][3]).toMatchObject({ usedLlm: true, promptTokens: 31 })
  })

  it('被规则顶上的那一步如实标 fallback，不拿请求里点名的模型充数', async () => {
    vi.mocked(createGymSession).mockResolvedValue(makeCreated('sess-1'))
    vi.mocked(stepGymSession).mockResolvedValue(makeStep())
    const invoke = vi.fn(async () => ({ ok: false, content: '', error: '模型返回空内容' }))

    await evaluateTaskSuite({
      suite: makeSuite([makeTask({ id: 't1', maxSteps: 2 })]),
      policies: ['llm'],
      ownerToken: 'owner-1',
      llm: { decisionInterval: 1, invoke, provider: 'minimax', model: 'stub-model' },
    })

    for (const call of vi.mocked(stepGymSession).mock.calls) {
      expect(call[3]).toStrictEqual({
        kind: 'llm',
        policyId: 'llm',
        promptVersion: expect.stringMatching(/^force-decision@/),
        usedLlm: false,
        fallback: true,
        reused: false,
      })
    }
  })

  it('走托管通道的步带着调用记录行号：问模型的步带（成败不论），沿用的步不带；来源写实际答上那家', async () => {
    vi.mocked(createGymSession).mockResolvedValue(makeCreated('sess-1'))
    vi.mocked(stepGymSession).mockResolvedValue(makeStep())
    // 第 0 步成功；第 2 步厂商两次都没答上；第 4 步故障转移后由另一家答上
    const answers = [
      {
        ok: true as const,
        content: '{"forceX": 5, "forceZ": 0}',
        providerId: 'minimax',
        model: 'stub-model',
        auditIds: [12],
      },
      { ok: false as const, content: '', error: '厂商服务出错', auditIds: [13, 14] },
      {
        ok: true as const,
        content: '{"forceX": 5, "forceZ": 0}',
        providerId: 'deepseek',
        model: 'deepseek-flash',
        auditIds: [15],
      },
    ]
    let asked = 0
    const invoke = vi.fn(async () => answers[asked++])

    await evaluateTaskSuite({
      suite: makeSuite([makeTask({ id: 't1', maxSteps: 6 })]),
      policies: ['llm'],
      ownerToken: 'owner-1',
      llm: { decisionInterval: 2, invoke, provider: 'minimax', model: 'stub-model' },
    })

    const sources = vi.mocked(stepGymSession).mock.calls.map((call) => call[3])
    expect(sources).toHaveLength(6)
    expect(sources[0]).toMatchObject({ usedLlm: true, callAuditIds: [12] })
    expect(sources[1]).not.toHaveProperty('callAuditIds')
    // 失败的那一步：沿用模型上一次的力，带着失败那两次尝试的行号
    expect(sources[2]).toMatchObject({ fallback: true, providerId: 'minimax', callAuditIds: [13, 14] })
    expect(sources[3]).toMatchObject({ reused: true, providerId: 'minimax' })
    expect(sources[3]).not.toHaveProperty('callAuditIds')
    // 请求里点名的还是 minimax，实际答上的是 deepseek：来源以答的那家为准
    expect(sources[4]).toMatchObject({
      usedLlm: true,
      providerId: 'deepseek',
      model: 'deepseek-flash',
      callAuditIds: [15],
    })
    expect(sources[5]).toMatchObject({ reused: true, providerId: 'deepseek' })
    expect(sources[5]).not.toHaveProperty('callAuditIds')
  })
})
