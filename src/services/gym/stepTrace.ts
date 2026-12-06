/**
 * 审计行的留档怎么读：这一步的力是谁定的、某一步的场地、轨迹点、一次提议怎么变成来源。
 *
 * 纯函数，不碰界面与网络——回放、表格、步详情都从这里取同一套口径。
 * 旧行（补留档之前写的）没有来源也没有快照：一律如实说「未记录」，
 * 不拿最新观测或猜测去填。
 */
import { findProvider } from '@/config/llmProviders'
import type { LlmCallRecord } from '@/services/api/llm'
import type { GymObservation, GymStepLogItem, GymStepSource } from '@/services/api/gymWorkbench'

/** 一次 LLM 提议的留档里，写进审计行用得到的部分 */
export interface ProposalProvenance {
  action: { forceX: number; forceZ: number }
  source: { provider?: string; model?: string }
  raw: string
  clamped: boolean
  original: { forceX: number; forceZ: number } | null
  references: Array<{ id: number; title: string }>
  usage?: { promptTokens?: number; completionTokens?: number }
  promptVersion?: string
  /** 走托管通道时，这次请求对应的调用记录行号（成败不论） */
  auditIds?: number[]
}

/** 轨迹线上的一个点（地面上方一点，避免和地面网格叠在一起） */
export interface TrailPoint {
  x: number
  y: number
  z: number
}

/**
 * 回看某一步时，它的快照处在什么状态。列表不带快照，看到哪一步才按 id 取哪一步。
 * 取到的快照只在 ready 里；loading / missing / error 各有一句如实的说法。
 */
export type StepSnapshotState =
  | { status: 'loading' }
  | { status: 'ready'; snapshot: GymObservation }
  | { status: 'missing' }
  | { status: 'error'; error: string }

/**
 * 这一步的力到底是谁定的——比来源类别细一层。
 *
 * 类别（source）只说走的是哪条路线；LLM 这条路线上还有「这一步有没有真的听模型」。
 * 模型没答上时，有的步是规则顶上的，有的步沿用的是更早一次模型出的力，
 * 笼统标成「LLM」就是把规则算的力说成模型出的。
 */
export type StepOrigin =
  /** 人工输入 */
  | 'manual'
  /** 这一步的力是模型这次出的 */
  | 'llm'
  /** 没有重新问模型，沿用上一次决策的力 */
  | 'llm-reused'
  /** 这次问了模型没答上，用的是更早一次它出的力 */
  | 'llm-stale'
  /** 问过模型但没答上，按规则算的力 */
  | 'rule-fallback'
  /** 规则策略 */
  | 'rule'
  /** 外部程序 */
  | 'client'
  /** 旧行，没记来源 */
  | 'none'

/** 表格那一格里的短叫法（右栏窄，四个字以内） */
const ORIGIN_LABELS: Record<StepOrigin, string> = {
  manual: '人工',
  llm: 'LLM',
  'llm-reused': 'LLM 沿用',
  'llm-stale': 'LLM 旧值',
  'rule-fallback': '规则顶上',
  rule: '规则',
  client: '外部',
  none: '未记录',
}

/** 每一种的一句话说明：鼠标停上去、步详情抬头都写这句 */
const ORIGIN_NOTES: Record<StepOrigin, string> = {
  manual: '这一步的力是人工输入的',
  llm: '这一步的力是模型这次出的',
  'llm-reused': '没有重新问模型，沿用上一次决策的力',
  'llm-stale': '模型这次没答上，用的是更早一次它出的力',
  'rule-fallback': '问过模型但没答上，按规则算的力',
  rule: '规则策略算出来的力',
  client: '外部程序发的动作，没带来源',
  none: '这一行写在补留档之前，没有记录来源',
}

type SourceLike = Pick<GymStepLogItem, 'source' | 'sourceMeta'>

/** 这一步的力是谁定的：由来源类别和这一步的明细一起定 */
export const stepOrigin = (row: SourceLike): StepOrigin => {
  if (row.source === null) return 'none'
  if (row.source !== 'llm') return row.source
  const meta = row.sourceMeta
  if (meta?.usedLlm) return 'llm'
  if (meta?.fallback) {
    // 沿用的是上一次模型出的力时，写得出是哪个模型出的；换规则顶上则没有模型可写
    return meta.model || meta.providerId ? 'llm-stale' : 'rule-fallback'
  }
  if (meta?.reused) return 'llm-reused'
  // 没有逐项标记的 LLM 行（交互式发的提议）：模型这次出的
  return 'llm'
}

/** 某一种来源在表格里的短叫法 */
export const originLabel = (origin: StepOrigin): string => ORIGIN_LABELS[origin]

/** 某一种来源的一句话说明 */
export const originNote = (origin: StepOrigin): string => ORIGIN_NOTES[origin]

/** 来源的叫法（表格那一格）；旧行如实说未记录 */
export const sourceLabel = (row: SourceLike): string => originLabel(stepOrigin(row))

/** 来源的一句话说明；与叫法同一套口径 */
export const sourceNote = (row: SourceLike): string => originNote(stepOrigin(row))

/** 不点开就容易看错来源的那三种：其余的短叫法已经说清了 */
const NOTABLE_ORIGINS: ReadonlySet<StepOrigin> = new Set<StepOrigin>([
  'llm-reused',
  'llm-stale',
  'rule-fallback',
])

/** 步详情抬头里跟在叫法后面的那一句；不需要加的来源返回空串 */
export const sourceHeadlineNote = (row: SourceLike): string => {
  const origin = stepOrigin(row)
  return NOTABLE_ORIGINS.has(origin) ? ORIGIN_NOTES[origin] : ''
}

/** 某一步当时的场地：快照取到了就是那一步之后的观测，旧行与还没取到的是 null */
const observationOfStep = (state: StepSnapshotState | undefined): GymObservation | null =>
  state?.status === 'ready' ? state.snapshot : null

/** 定点小数，不补零：1.5 而不是 1.50 */
const fixed = (value: number, digits: number): string => Number(value.toFixed(digits)).toString()

const round1 = (value: number): string => fixed(value, 1)

const compactId = (value: string): string => (value.length > 10 ? `${value.slice(0, 8)}…` : value)

/** 厂商写界面上的叫法；清单里认不出的代号原样显示 */
const providerName = (id: string): string => findProvider(id)?.name ?? id

/** 「哪家 / 哪个模型」；没有厂商代号时只写模型 */
const whoAnswered = (providerId: string | undefined, model: string): string =>
  providerId ? `${providerName(providerId)} / ${model}` : model

/** 这一步对应的托管调用记录行号；人工、规则、自带 Key 直连、旧行都是空数组 */
export const callRecordIds = (row: Pick<GymStepLogItem, 'sourceMeta'>): number[] =>
  row.sourceMeta?.callAuditIds ?? []

/** 步详情里「来源」一栏的几行说明；没有的行不出 */
export const sourceDetailLines = (
  row: Pick<GymStepLogItem, 'source' | 'sourceMeta'>,
): Array<{ label: string; value: string }> => {
  const meta = row.sourceMeta
  if (!meta) return []
  const lines: Array<{ label: string; value: string }> = []
  if (meta.model) {
    lines.push({ label: '模型', value: whoAnswered(meta.providerId, meta.model) })
  }
  if (meta.promptVersion) lines.push({ label: '提示词', value: meta.promptVersion })
  // 模型没答上 / 沿用上一次的那几种，力的来处写在抬头的叫法旁边（sourceHeadlineNote），这里不重复
  if (meta.clamped) {
    const from = meta.clampedFrom
      ? `，原来想给 (${round1(meta.clampedFrom.x)}, ${round1(meta.clampedFrom.z)}) N`
      : ''
    lines.push({ label: '收窄', value: `超出安全线，已等比缩回${from}` })
  }
  if (meta.promptTokens !== undefined || meta.completionTokens !== undefined) {
    lines.push({
      label: '用量',
      value: `输入 ${meta.promptTokens ?? 0} · 输出 ${meta.completionTokens ?? 0} token`,
    })
  }
  const callAuditIds = callRecordIds(row)
  if (callAuditIds.length > 0) {
    lines.push({
      label: '调用记录',
      value: `共 ${callAuditIds.length} 次（${callAuditIds.map((id) => `#${id}`).join('、')}）`,
    })
  }
  if (meta.policyId || meta.jobId) {
    lines.push({
      label: '评测',
      value: [meta.policyId, meta.jobId ? `任务 ${compactId(meta.jobId)}` : ''].filter(Boolean).join(' · '),
    })
  }
  if (meta.references && meta.references.length > 0) {
    lines.push({ label: '资料', value: `注入 ${meta.references.length} 条（id ${meta.references.join('、')}）` })
  }
  if (meta.raw) lines.push({ label: '模型原话', value: meta.raw })
  return lines
}

/** 步详情里「观测」一栏：这个智能体在这一步之后的位置、速度与距离；快照没取到就是空 */
export const observationLines = (
  row: Pick<GymStepLogItem, 'agentUuid'>,
  state: StepSnapshotState | undefined = undefined,
): Array<{ label: string; value: string }> => {
  const observation = observationOfStep(state)
  if (!observation) return []
  const agentView = observation.agents?.find((item) => item.uuid === row.agentUuid)
  const body = agentView ?? observation.agent
  if (!body) return []
  // 位置留到毫米：一步只挪几毫米的时候，一位小数会全显示成 0
  const vec = (v: { x: number; y: number; z: number }, digits: number): string =>
    `(${fixed(v.x, digits)}, ${fixed(v.y, digits)}, ${fixed(v.z, digits)})`
  return [
    { label: '位置', value: `${vec(body.position, 3)} m` },
    { label: '速度', value: `${vec(body.velocity, 2)} m/s` },
    // 单智能体的兼容视图里没有逐智能体距离，退到整局的
    { label: '距目标', value: `${fixed(agentView ? agentView.distance : observation.distance, 2)} m` },
  ]
}

/**
 * 轨迹线：一个受控物体从开局走到某一步（含）的位置序列。
 * 位置用每一行自带的 agentPosition（列表就带，不必为了画线去取每一步的快照）；
 * 没有快照的行跳过，到这一步都没有就是空数组——画不出就不画。
 * 多智能体会话里，别的智能体的行不算在这个物体的轨迹里。
 */
export const trailPoints = (
  rows: Pick<GymStepLogItem, 'id' | 'agentUuid' | 'agentPosition'>[],
  agentUuid: string | null,
  upToId: number | null = null,
): TrailPoint[] => {
  if (!agentUuid) return []
  const points: TrailPoint[] = []
  for (const row of rows) {
    if (upToId !== null && row.id > upToId) break
    if (row.agentUuid !== null && row.agentUuid !== agentUuid) continue
    const position = row.agentPosition
    if (position) points.push({ x: position.x, y: 0.04, z: position.z })
  }
  return points
}

/** 被拒原因的白话说明：错误码是后端的，这里翻成「为什么、怎么办」 */
const ERROR_EXPLANATIONS: Record<string, string> = {
  gym_force_out_of_range:
    '力超过了这个智能体的力上限（30 × 质量），后端没有施加。把力调到上限以内再发；带数字的原文见当次的修复指令。',
  gym_agent_done: '这个智能体已经完成（进圈或坠落），不能再施力。重置回合后重新开始。',
  gym_step_failed: '物理推进时出错，这一步没有生效。',
  gym_agent_invalid_mass: '智能体的质量不是正数，算不出力上限。',
}

export const explainErrorCode = (code: string | null): string =>
  code ? (ERROR_EXPLANATIONS[code] ?? '后端拒绝了这一步。') : ''

/** 托管调用失败的分类是后端的，这里翻成白话 */
const CALL_ERROR_EXPLANATIONS: Record<string, string> = {
  upstream_unreachable: '连不上厂商（网络不通或超时）',
  upstream_rate_limited: '厂商限流了',
  upstream_server_error: '厂商服务出错',
  upstream_client_error: '厂商拒绝了请求（多半是密钥或参数的问题）',
  upstream_invalid_response: '厂商返回的内容读不懂',
}

export const explainCallError = (code: string | undefined): string =>
  code ? (CALL_ERROR_EXPLANATIONS[code] ?? `厂商调用失败（${code}）`) : '厂商调用失败'

/**
 * 一条调用记录在步详情里怎么写：每次尝试两行——
 * 第一行是行号、成败与耗时，第二行是哪家的哪个模型答的与用量。窄栏里也放得下。
 */
export const callRecordLines = (record: LlmCallRecord): Array<{ label: string; value: string }> => {
  const who = whoAnswered(record.providerId, record.model)
  // 用量只认真数字：失败的尝试后端给的是 null，不能写成「输入 0」
  const promptTokens = typeof record.promptTokens === 'number' ? record.promptTokens : undefined
  const completionTokens =
    typeof record.completionTokens === 'number' ? record.completionTokens : undefined
  const used = promptTokens !== undefined || completionTokens !== undefined
  return [
    {
      label: `#${record.id}`,
      value: `${record.ok ? '成功' : `失败：${explainCallError(record.errorCode)}`} · ${record.latencyMs} ms`,
    },
    {
      label: '',
      value: `${who}${used ? ` · 输入 ${promptTokens ?? 0} · 输出 ${completionTokens ?? 0} token` : ''}`,
    },
  ]
}

/** 一次 LLM 提议送进执行面时写进审计行的来源 */
export const provenanceOfProposal = (proposal: ProposalProvenance): GymStepSource => {
  const promptTokens = proposal.usage?.promptTokens
  const completionTokens = proposal.usage?.completionTokens
  return {
    kind: 'llm',
    ...(proposal.source.model ? { model: proposal.source.model } : {}),
    ...(proposal.source.provider ? { providerId: proposal.source.provider } : {}),
    ...(proposal.promptVersion ? { promptVersion: proposal.promptVersion } : {}),
    clamped: proposal.clamped,
    ...(proposal.original
      ? { clampedFrom: { x: proposal.original.forceX, z: proposal.original.forceZ } }
      : {}),
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    raw: proposal.raw,
    ...(proposal.references.length > 0
      ? { references: proposal.references.map((item) => item.id) }
      : {}),
    ...(proposal.auditIds && proposal.auditIds.length > 0
      ? { callAuditIds: proposal.auditIds }
      : {}),
  }
}
