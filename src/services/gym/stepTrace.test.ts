import { describe, expect, it } from 'vitest'
import type { GymObservation, GymStepLogItem } from '@/services/api/gymWorkbench'
import {
  explainErrorCode,
  observationLines,
  observationOfStep,
  provenanceOfProposal,
  sourceDetailLines,
  sourceLabel,
  trailPoints,
} from './stepTrace'

/**
 * 审计行留档的读法：来源叫什么、某一步的场地是什么、轨迹线画哪些点、
 * 一次提议怎么变成写进审计行的来源。
 */

const bodyAt = (x: number) => ({
  uuid: 'agent-1',
  position: { x, y: 0.5, z: 0 },
  velocity: { x: 1.5, y: 0, z: -0.25 },
})

const snapshotAt = (x: number): GymObservation => ({
  agent: bodyAt(x),
  agents: [{ ...bodyAt(x), target: { x: 5, z: 0 }, distance: 5 - x, done: false }],
  objects: [bodyAt(x), { uuid: 'wall', position: { x: 0, y: 0, z: 3 }, velocity: { x: 0, y: 0, z: 0 } }],
  target: { x: 5, z: 0 },
  step: 1,
  maxSteps: 300,
  distance: 5 - x,
})

const row = (id: number, overrides: Partial<GymStepLogItem> = {}): GymStepLogItem => ({
  id,
  ts: '2026-12-06T10:00:00',
  ownerToken: 'owner',
  sessionId: 'sess-1',
  agentUuid: 'agent-1',
  roundIndex: 0,
  stepIndex: id - 1,
  forceX: 5,
  forceZ: 0,
  forceLimit: 30,
  applied: true,
  errorCode: null,
  distance: 4,
  reward: 0.1,
  terminated: false,
  truncated: false,
  latencyMs: 3,
  source: 'manual',
  sourceMeta: null,
  snapshot: null,
  ...overrides,
})

describe('sourceLabel', () => {
  it('四类来源各有一个叫法，旧行如实说未记录', () => {
    expect(sourceLabel('manual')).toBe('人工')
    expect(sourceLabel('llm')).toBe('LLM')
    expect(sourceLabel('rule')).toBe('规则')
    expect(sourceLabel('client')).toBe('外部')
    expect(sourceLabel(null)).toBe('未记录')
  })
})

describe('observationOfStep', () => {
  it('有快照给快照，旧行给 null——不编', () => {
    const snapshot = snapshotAt(1)
    expect(observationOfStep(row(1, { snapshot }))).toBe(snapshot)
    expect(observationOfStep(row(1))).toBeNull()
  })
})

describe('observationLines', () => {
  it('写这个智能体在这一步之后的位置、速度与距目标', () => {
    expect(observationLines(row(1, { snapshot: snapshotAt(1.25) }))).toEqual([
      { label: '位置', value: '(1.25, 0.5, 0) m' },
      { label: '速度', value: '(1.5, 0, -0.25) m/s' },
      { label: '距目标', value: '3.75 m' },
    ])
  })

  it('位置留到毫米：一步只挪几毫米时也看得出来', () => {
    const lines = observationLines(row(1, { snapshot: snapshotAt(0.0042) }))
    expect(lines[0]).toEqual({ label: '位置', value: '(0.004, 0.5, 0) m' })
  })

  it('没有快照就没有这几行', () => {
    expect(observationLines(row(1))).toEqual([])
  })
})

describe('sourceDetailLines', () => {
  it('LLM 来源：模型、提示词、收窄前的力、用量、原话，空的字段不出', () => {
    const lines = sourceDetailLines(
      row(1, {
        source: 'llm',
        sourceMeta: {
          model: 'stub-model',
          providerId: 'minimax',
          promptVersion: 'force-decision@789cd30f21f2',
          clamped: true,
          clampedFrom: { x: 40, z: 0 },
          promptTokens: 31,
          completionTokens: 7,
          raw: '{"forceX": 40, "forceZ": 0}',
          references: [3, 9],
        },
      }),
    )
    expect(lines).toEqual([
      { label: '模型', value: 'minimax / stub-model' },
      { label: '提示词', value: 'force-decision@789cd30f21f2' },
      { label: '收窄', value: '超出安全线，已等比缩回，原来想给 (40, 0) N' },
      { label: '用量', value: '输入 31 · 输出 7 token' },
      { label: '资料', value: '注入 2 条（id 3、9）' },
      { label: '模型原话', value: '{"forceX": 40, "forceZ": 0}' },
    ])
  })

  it('评测的规则策略：写策略与任务号；沿用与回落各有一句说明', () => {
    // 任务号很长：只留前 8 位
    expect(
      sourceDetailLines(
        row(1, { source: 'rule', sourceMeta: { policyId: 'constant', jobId: '9222b3076f8d' } }),
      ),
    ).toEqual([{ label: '评测', value: 'constant · 任务 9222b307…' }])
    expect(sourceDetailLines(row(1, { source: 'llm', sourceMeta: { reused: true } }))).toEqual([
      { label: '这一步', value: '沿用上一次决策的力，没有重新问模型' },
    ])
    expect(sourceDetailLines(row(1, { source: 'llm', sourceMeta: { fallback: true } }))).toEqual([
      { label: '这一步', value: '没听模型的：按规则算的力' },
    ])
  })

  it('人工输入与旧行没有明细', () => {
    expect(sourceDetailLines(row(1))).toEqual([])
    expect(sourceDetailLines(row(1, { source: null }))).toEqual([])
  })
})

describe('explainErrorCode', () => {
  it('把后端的错误码翻成「为什么、怎么办」，不认识的也给一句', () => {
    expect(explainErrorCode('gym_force_out_of_range')).toContain('把力调到上限以内再发')
    expect(explainErrorCode('gym_agent_done')).toContain('重置回合后重新开始')
    expect(explainErrorCode('something_new')).toBe('后端拒绝了这一步。')
    expect(explainErrorCode(null)).toBe('')
  })
})

describe('trailPoints', () => {
  it('从开局连到指定的那一步；没有快照的行跳过；不知道画谁就不画', () => {
    const rows = [
      row(1, { snapshot: snapshotAt(0.2) }),
      row(2),
      row(3, { snapshot: snapshotAt(0.9) }),
      row(4, { snapshot: snapshotAt(1.4) }),
    ]

    expect(trailPoints(rows, 'agent-1', 3)).toEqual([
      { x: 0.2, y: 0.04, z: 0 },
      { x: 0.9, y: 0.04, z: 0 },
    ])
    expect(trailPoints(rows, 'agent-1')).toHaveLength(3)
    expect(trailPoints(rows, null)).toEqual([])
    expect(trailPoints(rows, 'nobody', 4)).toEqual([])
    // 画面里只有墙的快照也画不出智能体的轨迹
    expect(trailPoints([row(1, { snapshot: snapshotAt(0) })], 'wall')).toEqual([
      { x: 0, y: 0.04, z: 3 },
    ])
  })
})

describe('provenanceOfProposal', () => {
  it('一次提议变成写进审计行的来源：没有的字段不带', () => {
    expect(
      provenanceOfProposal({
        action: { forceX: 24, forceZ: 0 },
        source: { provider: 'minimax', model: 'stub-model' },
        raw: '{"forceX": 30, "forceZ": 0}',
        clamped: true,
        original: { forceX: 30, forceZ: 0 },
        references: [{ id: 9, title: '力控经验' }],
        usage: { promptTokens: 31, completionTokens: 7 },
        promptVersion: 'force-decision@789cd30f21f2',
      }),
    ).toEqual({
      kind: 'llm',
      model: 'stub-model',
      providerId: 'minimax',
      promptVersion: 'force-decision@789cd30f21f2',
      clamped: true,
      clampedFrom: { x: 30, z: 0 },
      promptTokens: 31,
      completionTokens: 7,
      raw: '{"forceX": 30, "forceZ": 0}',
      references: [9],
    })

    expect(
      provenanceOfProposal({
        action: { forceX: 5, forceZ: 0 },
        source: {},
        raw: '{"forceX": 5, "forceZ": 0}',
        clamped: false,
        original: null,
        references: [],
      }),
    ).toEqual({ kind: 'llm', clamped: false, raw: '{"forceX": 5, "forceZ": 0}' })
  })
})
