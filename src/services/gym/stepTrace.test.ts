import { describe, expect, it } from 'vitest'
import type { GymObservation, GymStepLogItem } from '@/services/api/gymWorkbench'
import {
  callRecordIds,
  callRecordLines,
  describeFallbackReason,
  explainCallError,
  explainErrorCode,
  FAILURE_EXPLANATIONS,
  fallbackAdvice,
  fallbackReasonOf,
  observationLines,
  provenanceOfProposal,
  sourceDetailLines,
  sourceHeadlineNote,
  sourceLabel,
  sourceNote,
  stepOrigin,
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

/** 列表口径的一行：不带快照，只带这一步之后智能体在哪、有没有快照 */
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
  agentPosition: null,
  hasSnapshot: false,
  ...overrides,
})

/** 有快照的行：位置取自快照里这个智能体的位置 */
const rowAt = (id: number, x: number, overrides: Partial<GymStepLogItem> = {}): GymStepLogItem =>
  row(id, { agentPosition: { x, y: 0.5, z: 0 }, hasSnapshot: true, ...overrides })

const ready = (snapshot: GymObservation): { status: 'ready'; snapshot: GymObservation } => ({
  status: 'ready',
  snapshot,
})

describe('来源：这一步的力是谁定的', () => {
  const llmRow = (sourceMeta: NonNullable<GymStepLogItem['sourceMeta']>): GymStepLogItem =>
    row(1, { source: 'llm', sourceMeta })

  it('人工 / 规则 / 外部 / 旧行各有一个叫法', () => {
    expect(stepOrigin(row(1, { source: 'manual' }))).toBe('manual')
    expect(stepOrigin(row(1, { source: 'rule' }))).toBe('rule')
    expect(stepOrigin(row(1, { source: 'client' }))).toBe('client')
    expect(stepOrigin(row(1, { source: null }))).toBe('none')
    expect(sourceLabel(row(1, { source: 'manual' }))).toBe('人工')
    expect(sourceLabel(row(1, { source: 'rule' }))).toBe('规则')
    expect(sourceLabel(row(1, { source: 'client' }))).toBe('外部')
    expect(sourceLabel(row(1, { source: null }))).toBe('未记录')
  })

  it('LLM 路线上分四种：这次出的 / 沿用 / 没答上用了更早一次它出的力 / 没答上规则顶上的', () => {
    expect(stepOrigin(llmRow({ usedLlm: true, fallback: false, reused: false, model: 'm' }))).toBe(
      'llm',
    )
    // 交互式发的提议没有逐项标记：模型这次出的
    expect(stepOrigin(llmRow({ model: 'stub-model' }))).toBe('llm')
    expect(stepOrigin(llmRow({ usedLlm: false, fallback: false, reused: true }))).toBe('llm-reused')
    expect(stepOrigin(llmRow({ usedLlm: false, fallback: true, reused: false }))).toBe(
      'rule-fallback',
    )
    // 没答上、但沿用的是更早一次模型出的力：写得出是哪个模型出的
    expect(
      stepOrigin(
        llmRow({
          usedLlm: false,
          fallback: true,
          reused: false,
          model: 'stub-model',
          providerId: 'minimax',
        }),
      ),
    ).toBe('llm-stale')
  })

  it('规则顶上的那一步不再标成 LLM；每种叫法都配一句说明', () => {
    const fallback = llmRow({ usedLlm: false, fallback: true, reused: false })
    expect(sourceLabel(fallback)).toBe('规则顶上')
    expect(sourceNote(fallback)).toBe('问过模型但没答上，按规则算的力')

    expect(sourceLabel(llmRow({ reused: true }))).toBe('LLM 沿用')
    expect(sourceLabel(llmRow({ fallback: true, model: 'm' }))).toBe('LLM 旧值')
    expect(sourceLabel(llmRow({ usedLlm: true }))).toBe('LLM')
  })

  it('步详情抬头只给容易看错的三种加说明；来源明细里不再重复这一句', () => {
    expect(sourceHeadlineNote(llmRow({ usedLlm: true }))).toBe('')
    expect(sourceHeadlineNote(row(1, { source: 'manual' }))).toBe('')
    expect(sourceHeadlineNote(llmRow({ fallback: true }))).toBe('问过模型但没答上，按规则算的力')
    expect(sourceHeadlineNote(llmRow({ reused: true }))).toBe('没有重新问模型，沿用上一次决策的力')
    expect(sourceHeadlineNote(llmRow({ fallback: true, model: 'm' }))).toBe(
      '模型这次没答上，用的是更早一次它出的力',
    )
  })
})

describe('observationLines', () => {
  it('写这个智能体在这一步之后的位置、速度与距目标', () => {
    expect(observationLines(row(1), ready(snapshotAt(1.25)))).toEqual([
      { label: '位置', value: '(1.25, 0.5, 0) m' },
      { label: '速度', value: '(1.5, 0, -0.25) m/s' },
      { label: '距目标', value: '3.75 m' },
    ])
  })

  it('位置留到毫米：一步只挪几毫米时也看得出来', () => {
    const lines = observationLines(row(1), ready(snapshotAt(0.0042)))
    expect(lines[0]).toEqual({ label: '位置', value: '(0.004, 0.5, 0) m' })
  })

  it('快照没取到、还在取、这一步没有快照，都不出这几行', () => {
    expect(observationLines(row(1))).toEqual([])
    expect(observationLines(row(1), { status: 'missing' })).toEqual([])
    expect(observationLines(row(1), { status: 'loading' })).toEqual([])
    expect(observationLines(row(1), { status: 'error', error: '后端不可达' })).toEqual([])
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
      // 厂商写界面上的叫法，不写内部代号
      { label: '模型', value: 'MiniMax / stub-model' },
      { label: '提示词', value: 'force-decision@789cd30f21f2' },
      { label: '收窄', value: '超出安全线，已等比缩回，原来想给 (40, 0) N' },
      { label: '用量', value: '输入 31 · 输出 7 token' },
      { label: '资料', value: '注入 2 条（id 3、9）' },
      { label: '模型原话', value: '{"forceX": 40, "forceZ": 0}' },
    ])
  })

  it('评测的规则策略：写策略与任务号；沿用与回落的说明在抬头，明细里不重复', () => {
    // 任务号很长：只留前 8 位
    expect(
      sourceDetailLines(
        row(1, { source: 'rule', sourceMeta: { policyId: 'constant', jobId: '9222b3076f8d' } }),
      ),
    ).toEqual([{ label: '评测', value: 'constant · 任务 9222b307…' }])
    expect(sourceDetailLines(row(1, { source: 'llm', sourceMeta: { reused: true } }))).toEqual([])
    expect(sourceDetailLines(row(1, { source: 'llm', sourceMeta: { fallback: true } }))).toEqual([])
    // 旧值：写得出沿的是哪个模型出的力；这一步没有新的用量与原话
    expect(
      sourceDetailLines(
        row(1, {
          source: 'llm',
          sourceMeta: { fallback: true, model: 'stub-model', providerId: 'minimax' },
        }),
      ),
    ).toEqual([{ label: '模型', value: 'MiniMax / stub-model' }])
  })

  it('人工输入与旧行没有明细', () => {
    expect(sourceDetailLines(row(1))).toEqual([])
    expect(sourceDetailLines(row(1, { source: null }))).toEqual([])
  })

  it('走托管通道的：用量后面写一共几次调用、各是第几行', () => {
    expect(
      sourceDetailLines(
        row(1, {
          source: 'llm',
          sourceMeta: {
            model: 'stub-model',
            promptTokens: 31,
            completionTokens: 7,
            callAuditIds: [12, 13],
          },
        }),
      ).slice(-2),
    ).toEqual([
      { label: '用量', value: '输入 31 · 输出 7 token' },
      { label: '调用记录', value: '共 2 次（#12、#13）' },
    ])
  })
})

describe('callRecordIds', () => {
  it('走托管通道的步带着调用记录行号；人工、规则、自带 Key 直连、旧行都是空', () => {
    expect(
      callRecordIds(row(1, { source: 'llm', sourceMeta: { model: 'stub-model', callAuditIds: [12] } })),
    ).toEqual([12])
    expect(callRecordIds(row(1, { source: 'llm', sourceMeta: { model: 'stub-model' } }))).toEqual([])
    expect(callRecordIds(row(1))).toEqual([])
    expect(callRecordIds(row(1, { source: null }))).toEqual([])
  })
})

describe('callRecordLines', () => {
  it('一条记录两行：行号与成败耗时 / 哪家哪个模型与用量', () => {
    expect(
      callRecordLines({
        id: 12,
        ts: '2026-12-06T10:00:00',
        providerId: 'minimax',
        model: 'MiniMax-M3.1-Flash',
        ok: true,
        latencyMs: 320,
        promptTokens: 812,
        completionTokens: 40,
      }),
    ).toEqual([
      { label: '#12', value: '成功 · 320 ms' },
      { label: '', value: 'MiniMax / MiniMax-M3.1-Flash · 输入 812 · 输出 40 token' },
    ])
  })

  it('失败的记录把分类翻成白话；没有用量就不写；认不出的厂商原样写代号', () => {
    expect(
      callRecordLines({
        id: 13,
        ts: '2026-12-06T10:00:00',
        providerId: 'zhipu-coding',
        model: 'glm-5.2',
        ok: false,
        latencyMs: 1204,
        errorCode: 'upstream_server_error',
      }),
    ).toEqual([
      { label: '#13', value: '失败：厂商服务出错 · 1204 ms' },
      { label: '', value: '智谱 GLM（编码套餐） / glm-5.2' },
    ])
    expect(
      callRecordLines({
        id: 14,
        ts: '2026-12-06T10:00:00',
        providerId: 'someone-new',
        model: 'm',
        ok: false,
        latencyMs: 5,
        errorCode: 'something_new',
      }),
    ).toEqual([
      { label: '#14', value: '失败：厂商调用失败（something_new） · 5 ms' },
      { label: '', value: 'someone-new / m' },
    ])
    // 后端没给厂商代号时只写模型
    expect(
      callRecordLines({ id: 15, ts: '', providerId: '', model: 'm', ok: true, latencyMs: 5 })[1],
    ).toEqual({ label: '', value: 'm' })

    // 失败的尝试用量是 null：不写成「输入 0 · 输出 0 token」
    expect(
      callRecordLines({
        id: 16,
        ts: '',
        providerId: 'minimax',
        model: 'MiniMax-M3.1-Flash',
        ok: false,
        latencyMs: 5099,
        promptTokens: null as unknown as number,
        completionTokens: null as unknown as number,
        errorCode: 'upstream_unreachable',
      })[1],
    ).toEqual({ label: '', value: 'MiniMax / MiniMax-M3.1-Flash' })
  })
})

describe('explainCallError', () => {
  it('后端的分类各有白话，没给分类也说一句', () => {
    expect(explainCallError('upstream_unreachable')).toBe('连不上厂商（网络不通或超时）')
    expect(explainCallError('upstream_rate_limited')).toBe('厂商限流了')
    expect(explainCallError('upstream_client_error')).toContain('密钥')
    expect(explainCallError('upstream_invalid_response')).toContain('读不懂')
    expect(explainCallError(undefined)).toBe('厂商调用失败')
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
  it('从已加载的最早一行连到指定的那一步；没有快照的行跳过；不知道画谁就不画', () => {
    const rows = [rowAt(1, 0.2), row(2), rowAt(3, 0.9), rowAt(4, 1.4)]

    expect(trailPoints(rows, 'agent-1', 3)).toEqual([
      { x: 0.2, y: 0.04, z: 0 },
      { x: 0.9, y: 0.04, z: 0 },
    ])
    expect(trailPoints(rows, 'agent-1')).toHaveLength(3)
    expect(trailPoints(rows, null)).toEqual([])
    expect(trailPoints(rows, 'nobody', 4)).toEqual([])
    expect(trailPoints([row(1), row(2)], 'agent-1')).toEqual([])
  })

  it('多智能体：每个物体只连自己的行，别的智能体的行不算进来', () => {
    const rows = [
      rowAt(1, 0, { agentUuid: 'a' }),
      rowAt(2, 5, { agentUuid: 'b' }),
      rowAt(3, 1, { agentUuid: 'a' }),
      rowAt(4, 6, { agentUuid: 'b' }),
    ]

    expect(trailPoints(rows, 'a')).toEqual([
      { x: 0, y: 0.04, z: 0 },
      { x: 1, y: 0.04, z: 0 },
    ])
    expect(trailPoints(rows, 'b')).toEqual([
      { x: 5, y: 0.04, z: 0 },
      { x: 6, y: 0.04, z: 0 },
    ])
  })

  it('多智能体上线之前的行没有 agentUuid：位置就是主智能体的，照画', () => {
    const rows = [rowAt(1, 0.3, { agentUuid: null }), rowAt(2, 0.7, { agentUuid: null })]
    expect(trailPoints(rows, 'agent-1')).toEqual([
      { x: 0.3, y: 0.04, z: 0 },
      { x: 0.7, y: 0.04, z: 0 },
    ])
  })
})

describe('失败原因：每一种都有一句白话与一句怎么办', () => {
  const rejected = { kind: 'upstream_rejected', statusCode: 401, message: 'login fail…' }

  it('每一类失败都有白话与怎么办；域名解析失败与超时是两句不同的话', () => {
    const kinds = Object.keys(FAILURE_EXPLANATIONS)
    expect(kinds.length).toBeGreaterThanOrEqual(18)
    for (const kind of kinds) {
      expect(describeFallbackReason({ kind })).toBe(FAILURE_EXPLANATIONS[kind].label)
      expect(fallbackAdvice({ kind })).toBe(FAILURE_EXPLANATIONS[kind].advice)
      expect(FAILURE_EXPLANATIONS[kind].advice.length).toBeGreaterThan(0)
    }
    expect(describeFallbackReason({ kind: 'dns_failed' })).not.toBe(
      describeFallbackReason({ kind: 'timeout' }),
    )
    expect(explainCallError('upstream_dns_failed')).not.toBe(explainCallError('upstream_timeout'))
  })

  it('厂商拒绝写成「厂商拒绝（401）：login fail…」，并附一句怎么办', () => {
    expect(describeFallbackReason(rejected)).toBe('厂商拒绝（401）：login fail…')
    expect(fallbackAdvice(rejected)).toContain('401')
    // 没有状态码时不写括号；没有原话时不写冒号
    expect(describeFallbackReason({ kind: 'rate_limited' })).toBe('厂商限流')
  })

  it('认不出的种类用后端给的 label，原话照写；怎么办给一句通用的', () => {
    expect(describeFallbackReason({ kind: 'weird', label: '后端的说法', message: 'x' })).toBe(
      '后端的说法：x',
    )
    expect(fallbackAdvice({ kind: 'weird' })).toContain('调用记录')
  })

  it('步详情：回落的步写「回落原因 + 怎么办」，旧行没有这两行', () => {
    const withReason = row(1, {
      source: 'llm',
      sourceMeta: { usedLlm: false, fallback: true, reused: false, fallbackReason: rejected },
    })
    const lines = sourceDetailLines(withReason)
    expect(lines).toContainEqual({ label: '回落原因', value: '厂商拒绝（401）：login fail…' })
    expect(lines.some((line) => line.label === '怎么办')).toBe(true)
    expect(fallbackReasonOf(withReason)).toEqual(rejected)

    const legacy = row(2, { source: 'llm', sourceMeta: { fallback: true } })
    expect(sourceDetailLines(legacy).some((line) => line.label === '回落原因')).toBe(false)
    expect(fallbackReasonOf(legacy)).toBeUndefined()
  })

  it('调用记录：状态码与原话一起写，附一句怎么办；自动重试的第二次标出来', () => {
    const record = {
      id: 7,
      ts: '2026-12-07T00:00:00',
      providerId: 'minimax',
      model: 'm',
      ok: false,
      latencyMs: 12,
      errorCode: 'upstream_client_error',
      providerStatusCode: 401,
      providerMessage: 'login fail…',
      failureKind: 'upstream_rejected',
      attemptNo: 2,
    }
    const lines = callRecordLines(record)
    expect(lines[0].value).toContain('失败：厂商拒绝（401）：login fail…')
    expect(lines.some((line) => line.value.includes('401 / 403'))).toBe(true)
    expect(lines.at(-1)?.value).toContain('第 2 次尝试')

    // 旧行只有粗分类：退回旧口径，不多出「怎么办」与「第几次尝试」
    const legacy = callRecordLines({
      ...record,
      failureKind: null,
      providerStatusCode: null,
      providerMessage: null,
      attemptNo: null,
    })
    expect(legacy[0].value).toContain('失败：厂商拒绝了请求')
    expect(legacy).toHaveLength(2)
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

  it('走托管通道时带上调用记录行号；直连没有行号就不带这一项', () => {
    const minimal = {
      action: { forceX: 5, forceZ: 0 },
      source: { provider: 'minimax', model: 'stub-model' },
      raw: '{"forceX": 5, "forceZ": 0}',
      clamped: false,
      original: null,
      references: [],
    }
    expect(provenanceOfProposal({ ...minimal, auditIds: [12, 13] })).toEqual({
      kind: 'llm',
      model: 'stub-model',
      providerId: 'minimax',
      clamped: false,
      raw: '{"forceX": 5, "forceZ": 0}',
      callAuditIds: [12, 13],
    })
    expect(provenanceOfProposal({ ...minimal, auditIds: [] })).toEqual({
      kind: 'llm',
      model: 'stub-model',
      providerId: 'minimax',
      clamped: false,
      raw: '{"forceX": 5, "forceZ": 0}',
    })
  })
})
