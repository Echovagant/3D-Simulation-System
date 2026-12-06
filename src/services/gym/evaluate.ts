/**
 * Agent 评测台 · 批量评测 runner。
 *
 * 逐「任务 × 策略」建会话、循环推进、最后一定销毁会话（后端是内存态，最多 32 个，
 * 不清理会把后续任务挤掉）。规则策略只用观测里的位置/目标算力，不调 LLM：
 *
 * - 恒定推力（constant）：方向朝目标，力大小 = 力上限 × 50%
 * - 比例控制（proportional）：方向朝目标，力大小 = min(力上限 × 80%, 距离 × 2)
 *
 * LLM 策略（llm）走 `decideLlmForce`：每 N 步决策一次，预算耗尽 / 连续失败 /
 * 冷却时回落 proportional。作业按有界并发池执行，结果按输入顺序落位。
 *
 * 力分量必须满足 `hypot(forceX, forceZ) <= forceLimit`，否则后端回 422。
 * 单次运行的失败（后端不可达 / 422 / 清理失败 / 取消）只记在那一行 `error` 里，
 * 不中断整批——批量评测的意义就是「哪几条没跑起来」也要看得见。
 */
import {
  createGymSession,
  deleteGymSession,
  stepGymSession,
  type GymObservation,
  type GymStepSource,
} from '@/services/api/gymWorkbench'
import { ApiError, isApiUnavailable } from '@/services/api/client'
import type {
  GymEvalPolicyId,
  GymEvalPolicySummary,
  GymEvalProgress,
  GymEvalRunResult,
  GymEvalSummary,
  GymRulePolicyId,
  GymTask,
  GymTaskSuite,
} from '@/stores/gymEvaluationStore'
import {
  createLlmPolicyState,
  decideLlmForce,
  type LlmPolicyConfig,
  type LlmPolicyState,
} from './llmPolicy'
import { gymDecisionPromptVersion } from '@/services/llm/gymDecision'
import type { EvaluationInvokeFn } from '@/stores/llmStore'

/** 策略对比里的一行指标：数值 + 相对基准策略的差值（Δ = 当前 - 基准） */
export interface GymPolicyComparison {
  policyId: GymEvalPolicyId
  /** 该策略的运行数（含失败） */
  runs: number
  runsDelta: number
  /** 0~1；分母是该策略全部运行 */
  successRate: number
  successRateDelta: number
  /** 平均步数只统计无错误的运行 */
  avgSteps: number
  avgStepsDelta: number
  /** 平均 reward 只统计无错误的运行 */
  avgReward: number
  avgRewardDelta: number
  /** 平均最终距离只统计「无错误且记录了最终距离」的运行；没有数据时为 null */
  avgFinalDistance: number | null
  avgFinalDistanceDelta: number | null
  /** 带 error 的运行数 */
  errors: number
  errorsDelta: number
  /** 含 LLM 指标的运行数；纯规则策略的结果里没有这一组字段 */
  llmRuns?: number
  avgLlmCalls?: number
  avgPromptTokens?: number
  avgCompletionTokens?: number
  avgFallbackRate?: number
}

/** 逐任务矩阵里的一格：某个任务在某策略下的结果 */
export interface GymTaskComparisonCell {
  policyId: GymEvalPolicyId
  success: boolean
  steps: number
  error: string | null
}

/** 逐任务矩阵的一行：一个任务在各策略下的结果（缺失时为 null） */
export interface GymTaskComparisonRow {
  taskId: string
  taskName: string
  /** 与 comparison.policies 顺序一致 */
  cells: Array<GymTaskComparisonCell | null>
}

/** 策略对比的完整结果 */
export interface GymEvalComparison {
  /** 作为 Δ 基准的第一个策略；没有任何策略时为 null */
  baselinePolicyId: GymEvalPolicyId | null
  policies: GymPolicyComparison[]
  matrix: GymTaskComparisonRow[]
}

/** 目标圈半径（米），与后端 gym_service.GOAL_RADIUS 同口径 */
export const GYM_EVAL_GOAL_RADIUS = 0.5

/** forceLimit 缺失时的保守回落；后端默认 30 × 1kg = 30N */
const FALLBACK_FORCE_LIMIT = 30

/** 恒定推力策略：出力占力上限的比例 */
export const CONSTANT_POLICY_RATIO = 0.5

/** 比例控制策略：出力最多用到力上限的 80%（留 20% 余量避免 422） */
export const PROPORTIONAL_POLICY_MAX_RATIO = 0.8

/** 比例控制策略的增益：离目标 1m 给 2N */
export const PROPORTIONAL_POLICY_GAIN = 2

const POLICY_LABELS: Record<GymEvalPolicyId, string> = {
  constant: '恒定推力',
  proportional: '比例控制',
  llm: 'LLM 策略',
}

/** LLM 策略的配置：出网口由界面注入，预算与间隔可覆盖 */
export type EvaluateLlmConfig = Omit<LlmPolicyConfig, 'invoke' | 'maxCallsPerRun'> & {
  invoke: EvaluationInvokeFn
  /** 单 run 调用上限（默认 60） */
  maxCallsPerRun?: number
}

/** 一次性批量评测的输入 */
export interface EvaluateTaskSuiteInput {
  suite: GymTaskSuite
  policies: GymEvalPolicyId[]
  ownerToken: string
  /** 每开始 / 完成一个「任务 × 策略」回调一次 */
  onProgress?: (progress: GymEvalProgress) => void
  /** 每完成一个「任务 × 策略」回调一次（完成顺序，不保证输入顺序） */
  onResult?: (result: GymEvalRunResult) => void
  /** 有界并发（默认 1，clamp 1..4）；SQLite 写锁下建议 ≤2 */
  concurrency?: number
  /** 软取消：停止派发新作业，在途作业在当前步返回后停止并清理 */
  signal?: AbortSignal
  /** 选择 LLM 策略时必须给；不选则完全不需要 */
  llm?: EvaluateLlmConfig
}

/** 一次性批量评测的输出 */
export interface GymEvalEvaluation {
  results: GymEvalRunResult[]
  summary: GymEvalSummary
  wallClockMs: number
}

/** 一步动作（与 step 端点同形状） */
export interface GymEvalForce {
  forceX: number
  forceZ: number
}

export interface GymEvalForceInput {
  policy: GymRulePolicyId
  observation: GymObservation
  /** create 响应里的力上限（牛） */
  forceLimit: number
}

const resolveForceLimit = (value: number): number =>
  Number.isFinite(value) && value > 0 ? value : FALLBACK_FORCE_LIMIT

/**
 * 按策略算一步推力。
 *
 * 方向永远是「当前智能体位置 → 目标」的单位向量；力大小由策略决定，
 * 最后统一收在 forceLimit 以内。没有智能体或已经贴到目标时给零力。
 */
export const computeGymEvalForce = (input: GymEvalForceInput): GymEvalForce => {
  const agent = input.observation.agent
  if (!agent) return { forceX: 0, forceZ: 0 }

  const target = input.observation.target
  const dx = target.x - agent.position.x
  const dz = target.z - agent.position.z
  const distance = Math.hypot(dx, dz)
  const limit = resolveForceLimit(input.forceLimit)

  const requested =
    input.policy === 'constant'
      ? limit * CONSTANT_POLICY_RATIO
      : Math.min(limit * PROPORTIONAL_POLICY_MAX_RATIO, distance * PROPORTIONAL_POLICY_GAIN)

  if (!(distance > 0) || !(requested > 0)) return { forceX: 0, forceZ: 0 }

  // 留 1e-9 的相对余量：归一化与乘法各带一次舍入，贴着上限仍可能多出 1 ulp
  const magnitude = Math.min(requested, limit * (1 - 1e-9))
  const forceX = (dx / distance) * magnitude
  const forceZ = (dz / distance) * magnitude

  // 兜底：极端浮点情况下再等比缩一次，保证 hypot <= limit
  const actual = Math.hypot(forceX, forceZ)
  if (actual > limit) {
    const scale = limit / actual
    return { forceX: forceX * scale, forceZ: forceZ * scale }
  }
  return { forceX, forceZ }
}

type EvalPhase = 'create' | 'step'

/** 把失败翻译成一行可读文案；后端不在与业务错误分开说 */
const describeRunError = (error: unknown, phase: EvalPhase): string => {
  if (isApiUnavailable(error)) {
    return phase === 'create' ? '后端不可达，会话没建起来' : '后端不可达，这一步没送出去'
  }
  if (error instanceof ApiError) return error.message || `后端返回 ${error.status}`
  if (error instanceof Error && error.message) return error.message
  return '未知错误'
}

interface RunSingleOptions {
  /** 软取消：每一步开始前检查，在途步骤返回后不再派发 */
  signal?: AbortSignal
  /** LLM 策略必须给；规则策略忽略 */
  llm?: EvaluateLlmConfig
}

/**
 * 跑一个「任务 × 策略」。
 *
 * 会话一定在 finally 里销毁：step 失败、422、取消、甚至中途抛异常都不能留内存会话。
 * success 口径：最终距离 <= 0.5m。**不能只看 terminated**——后端把
 * 「全部智能体都 done」都算 terminated，其中包含「坠出世界」这种失败终局，
 * 只看 terminated 会把掉下平台的 run 记成成功。
 */
const runSingle = async (
  task: GymTask,
  policyId: GymEvalPolicyId,
  ownerToken: string,
  options: RunSingleOptions = {},
): Promise<GymEvalRunResult> => {
  const startedAt = Date.now()
  const llmConfig = policyId === 'llm' ? options.llm : undefined

  if (policyId === 'llm' && !llmConfig) {
    return {
      taskId: task.id,
      taskName: task.name,
      policyId,
      success: false,
      steps: 0,
      totalReward: 0,
      wallClockMs: Date.now() - startedAt,
      finalDistance: null,
      error: 'LLM 策略未配置评测通道（只支持后端托管模式）',
      llmCalls: 0,
      promptTokens: 0,
      completionTokens: 0,
      fallbackSteps: 0,
      fallbackRate: 0,
      clampedActions: 0,
      budgetExhausted: false,
      degradedAtStep: null,
    }
  }

  let sessionId = ''
  let steps = 0
  let totalReward = 0
  let finalDistance = Number.POSITIVE_INFINITY
  let success = false
  let error: string | null = null
  let canceled = false
  let lastStep: { reward: number; terminated: boolean; truncated: boolean } | null = null
  let policyState: LlmPolicyState | null = llmConfig ? createLlmPolicyState() : null

  try {
    const created = await createGymSession(ownerToken, {
      scene: task.scene,
      target: task.target,
      maxSteps: task.maxSteps,
      ...(task.params && Object.keys(task.params).length > 0 ? { params: task.params } : {}),
    })
    sessionId = created.sessionId

    let observation = created.observation
    let terminated = created.terminated
    let truncated = created.truncated
    finalDistance = observation.distance

    // 建会话时已经在目标圈内：0 步成功，不再发动作
    while (
      !terminated &&
      !truncated &&
      steps < task.maxSteps &&
      finalDistance > GYM_EVAL_GOAL_RADIUS
    ) {
      if (options.signal?.aborted) {
        canceled = true
        error = '已取消'
        break
      }
      if (!observation.agent) {
        error = '观测里没有智能体，无法计算推力'
        break
      }

      let action: GymEvalForce
      // 每一步的来源写进审计行：规则策略写策略 id，LLM 策略如实标这一步是不是模型出的力
      let stepSource: GymStepSource
      if (policyId === 'llm' && llmConfig && policyState) {
        const decision = await decideLlmForce({
          observation,
          forceLimit: created.forceLimit,
          step: steps,
          maxSteps: task.maxSteps,
          lastStep,
          config: {
            decisionInterval: llmConfig.decisionInterval,
            maxCallsPerRun: llmConfig.maxCallsPerRun ?? 60,
            invoke: llmConfig.invoke,
            ...(llmConfig.provider ? { provider: llmConfig.provider } : {}),
            ...(llmConfig.model ? { model: llmConfig.model } : {}),
            ...(llmConfig.baseUrl ? { baseUrl: llmConfig.baseUrl } : {}),
          },
          state: policyState,
        })
        policyState = decision.state
        action = decision.action
        // 与后端评测 worker 同一口径：问模型的那一步才带收窄、用量与原话；
        // 被规则顶上的那一步没有模型可写，不拿请求里点名的模型充数。
        // 只要问过模型（成败不论），就带着这次请求对应的托管调用记录行号
        const asked = decision.usedLlm
        stepSource = {
          kind: 'llm',
          policyId: 'llm',
          promptVersion: decision.promptVersion ?? (await gymDecisionPromptVersion(false)),
          usedLlm: asked,
          fallback: decision.fallback,
          reused: !asked && !decision.fallback,
          ...(decision.provider ? { providerId: decision.provider } : {}),
          ...(decision.model ? { model: decision.model } : {}),
          ...(decision.auditIds ? { callAuditIds: decision.auditIds } : {}),
          ...(asked
            ? {
                clamped: decision.clamped ?? false,
                ...(decision.original
                  ? { clampedFrom: { x: decision.original.forceX, z: decision.original.forceZ } }
                  : {}),
                ...(decision.promptTokens !== undefined
                  ? { promptTokens: decision.promptTokens }
                  : {}),
                ...(decision.completionTokens !== undefined
                  ? { completionTokens: decision.completionTokens }
                  : {}),
                raw: decision.raw ?? '',
              }
            : {}),
        }
        // 决策期间被取消：不再把这一步送出去，直接清理
        if (options.signal?.aborted) {
          canceled = true
          error = '已取消'
          break
        }
      } else {
        action = computeGymEvalForce({
          policy: policyId as GymRulePolicyId,
          observation,
          forceLimit: created.forceLimit,
        })
        stepSource = { kind: 'rule', policyId }
      }

      const stepped = await stepGymSession(ownerToken, sessionId, action, stepSource)
      steps += 1
      totalReward += stepped.reward
      lastStep = {
        reward: stepped.reward,
        terminated: stepped.terminated,
        truncated: stepped.truncated,
      }
      observation = stepped.observation
      finalDistance = observation.distance
      terminated = stepped.terminated
      truncated = stepped.truncated
    }

    success = error === null && finalDistance <= GYM_EVAL_GOAL_RADIUS
  } catch (caught) {
    error = describeRunError(caught, sessionId ? 'step' : 'create')
  } finally {
    if (sessionId) {
      try {
        await deleteGymSession(ownerToken, sessionId)
      } catch (cleanupError) {
        // 清理失败不推翻已经跑出来的结果，但必须让人看见
        if (!error) error = `会话清理失败：${describeRunError(cleanupError, 'step')}`
      }
    }
  }

  const llmMetrics = policyState
    ? {
        llmCalls: policyState.llmCalls,
        promptTokens: policyState.promptTokens,
        completionTokens: policyState.completionTokens,
        fallbackSteps: policyState.fallbackSteps,
        fallbackRate: steps > 0 ? policyState.fallbackSteps / steps : 0,
        clampedActions: policyState.clampedActions,
        budgetExhausted: policyState.budgetExhausted,
        degradedAtStep: policyState.degradedAtStep,
      }
    : {}

  return {
    taskId: task.id,
    taskName: task.name,
    policyId,
    success,
    steps,
    totalReward,
    wallClockMs: Date.now() - startedAt,
    // 失败时 finalDistance 仍是 Infinity：落成 null，界面显示为「—」
    finalDistance: Number.isFinite(finalDistance) ? finalDistance : null,
    // 会话已在 finally 里销毁，审计行还在：凭这个 id 能回看逐步轨迹
    ...(sessionId ? { sessionId } : {}),
    ...(llmMetrics as Partial<GymEvalRunResult>),
    ...(canceled ? { canceled: true } : {}),
    error,
  }
}

const average = (values: number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length

const summarizePolicy = (
  policyId: GymEvalPolicyId,
  results: GymEvalRunResult[],
): GymEvalPolicySummary => {
  const runs = results.filter((result) => result.policyId === policyId)
  const healthy = runs.filter((result) => result.error === null)
  const successes = runs.filter((result) => result.success).length
  const llmHealthy = healthy.filter((result) => typeof result.llmCalls === 'number')
  return {
    policyId,
    runs: runs.length,
    successes,
    successRate: runs.length > 0 ? successes / runs.length : 0,
    avgSteps: average(healthy.map((result) => result.steps)),
    avgReward: average(healthy.map((result) => result.totalReward)),
    avgLatencyMs: average(healthy.map((result) => result.wallClockMs)),
    // 旧记录没有 LLM 指标：计 0 次、均值计 0，汇总形状保持稳定
    llmRuns: llmHealthy.length,
    avgLlmCalls: average(llmHealthy.map((result) => result.llmCalls as number)),
    avgPromptTokens: average(llmHealthy.map((result) => result.promptTokens ?? 0)),
    avgCompletionTokens: average(llmHealthy.map((result) => result.completionTokens ?? 0)),
    avgFallbackRate: average(llmHealthy.map((result) => result.fallbackRate ?? 0)),
  }
}

/**
 * 汇总明细。
 *
 * 成功率的分母是全部运行（失败也是「没成功」）；平均步数 / reward / 耗时
 * 只统计没有 error 的运行，避免「后端不可达」的 0 步把均值拉低。
 * `policies` 传了就把这些策略都列出来（即使 0 次运行），没传则从结果里推。
 */
export const summarizeGymEvalResults = (
  results: GymEvalRunResult[],
  policies?: GymEvalPolicyId[],
): GymEvalSummary => {
  const policyIds = [
    ...new Set([
      ...(policies ?? []),
      ...results.map((result) => result.policyId),
    ]),
  ]
  const healthy = results.filter((result) => result.error === null)
  const successes = results.filter((result) => result.success).length

  return {
    totalRuns: results.length,
    successes,
    successRate: results.length > 0 ? successes / results.length : 0,
    avgSteps: average(healthy.map((result) => result.steps)),
    avgReward: average(healthy.map((result) => result.totalReward)),
    avgLatencyMs: average(healthy.map((result) => result.wallClockMs)),
    byPolicy: policyIds.map((policyId) => summarizePolicy(policyId, results)),
  }
}

const averageOrNull = (values: number[]): number | null =>
  values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length

/**
 * 策略对比（纯函数）。
 *
 * 口径与 `summarizeGymEvalResults` 保持一致：成功率分母是全部运行（失败也算没成功），
 * 平均步数 / reward / 最终距离只统计无错误的运行。差值 Δ = 当前策略 - 第一个策略，
 * 基准策略自己的 Δ 恒为 0。逐任务矩阵按任务首次出现的顺序排，单元格缺失（该任务
 * 没有这个策略的结果）时为 null，便于看出差异来自哪个任务。
 */
export const compareGymEvalResults = (
  results: GymEvalRunResult[],
  policies: GymEvalPolicyId[],
): GymEvalComparison => {
  const policyIds = [
    ...new Set([...policies, ...results.map((result) => result.policyId)]),
  ]

  const baseRows = policyIds.map((policyId) => {
    const runs = results.filter((result) => result.policyId === policyId)
    const healthy = runs.filter((result) => result.error === null)
    const successes = runs.filter((result) => result.success).length
    const distances = healthy
      .map((result) => result.finalDistance)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    const llmHealthy = healthy.filter((result) => typeof result.llmCalls === 'number')
    return {
      policyId,
      runs: runs.length,
      successRate: runs.length > 0 ? successes / runs.length : 0,
      avgSteps: average(healthy.map((result) => result.steps)),
      avgReward: average(healthy.map((result) => result.totalReward)),
      avgFinalDistance: averageOrNull(distances),
      errors: runs.length - healthy.length,
      llmRuns: llmHealthy.length,
      avgLlmCalls: average(llmHealthy.map((result) => result.llmCalls as number)),
      avgPromptTokens: average(llmHealthy.map((result) => result.promptTokens ?? 0)),
      avgCompletionTokens: average(llmHealthy.map((result) => result.completionTokens ?? 0)),
      avgFallbackRate: average(llmHealthy.map((result) => result.fallbackRate ?? 0)),
    }
  })

  const baseline = baseRows[0]
  const comparisonRows: GymPolicyComparison[] = baseRows.map((row) => ({
    ...row,
    runsDelta: baseline ? row.runs - baseline.runs : 0,
    successRateDelta: baseline ? row.successRate - baseline.successRate : 0,
    avgStepsDelta: baseline ? row.avgSteps - baseline.avgSteps : 0,
    avgRewardDelta: baseline ? row.avgReward - baseline.avgReward : 0,
    avgFinalDistanceDelta:
      baseline && row.avgFinalDistance !== null && baseline.avgFinalDistance !== null
        ? row.avgFinalDistance - baseline.avgFinalDistance
        : null,
    errorsDelta: baseline ? row.errors - baseline.errors : 0,
  }))

  // 逐任务矩阵：任务顺序按明细里首次出现排，策略列顺序与上面一致
  const taskOrder: Array<{ taskId: string; taskName: string }> = []
  const seenTasks = new Set<string>()
  for (const result of results) {
    if (seenTasks.has(result.taskId)) continue
    seenTasks.add(result.taskId)
    taskOrder.push({ taskId: result.taskId, taskName: result.taskName })
  }

  const matrix: GymTaskComparisonRow[] = taskOrder.map((task) => ({
    ...task,
    cells: policyIds.map((policyId) => {
      const matched = results.find(
        (result) => result.taskId === task.taskId && result.policyId === policyId,
      )
      if (!matched) return null
      return {
        policyId,
        success: matched.success,
        steps: matched.steps,
        error: matched.error,
      }
    }),
  }))

  return {
    baselinePolicyId: policyIds[0] ?? null,
    policies: comparisonRows,
    matrix,
  }
}

/** CSV 单元格：含逗号/引号/换行时加引号并转义内部引号 */
const csvCell = (value: string | number | boolean | null): string => {
  const text = value === null ? '' : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** 把明细导出为 CSV（任务、策略、成功、步数、奖励、耗时、错误；有 LLM 指标时追加列） */
export const serializeGymEvalResultsCsv = (results: GymEvalRunResult[]): string => {
  const hasLlm = results.some((result) => typeof result.llmCalls === 'number')
  const header: Array<string | number | boolean | null> = [
    '任务',
    '策略',
    '成功',
    '步数',
    '总奖励',
    '耗时(ms)',
    '错误',
  ]
  if (hasLlm) header.push('LLM调用', '输入token', '输出token', '回落步数', '回落率')
  const rows: Array<Array<string | number | boolean | null>> = [
    header,
    ...results.map((result) => {
      const base: Array<string | number | boolean | null> = [
        result.taskName,
        POLICY_LABELS[result.policyId],
        result.success ? '是' : '否',
        result.steps,
        result.totalReward,
        result.wallClockMs,
        result.error,
      ]
      if (hasLlm) {
        base.push(
          result.llmCalls ?? 0,
          result.promptTokens ?? 0,
          result.completionTokens ?? 0,
          result.fallbackSteps ?? 0,
          result.fallbackRate ?? 0,
        )
      }
      return base
    }),
  ]
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n'
}

/** 并发上限：SQLite 写锁下 4 已是保守边界 */
export const MAX_GYM_EVAL_CONCURRENCY = 4

/** 把并发收敛到 1..4 的整数；非法值回落到默认 1 */
export const resolveGymEvalConcurrency = (value: number | undefined): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1
  return Math.min(MAX_GYM_EVAL_CONCURRENCY, Math.max(1, Math.round(value)))
}

/** 没开始就被取消的作业行 */
const canceledResult = (task: GymTask, policyId: GymEvalPolicyId): GymEvalRunResult => ({
  taskId: task.id,
  taskName: task.name,
  policyId,
  success: false,
  steps: 0,
  totalReward: 0,
  wallClockMs: 0,
  finalDistance: null,
  error: '已取消',
  canceled: true,
})

/**
 * 批量跑完一套任务。
 *
 * 「任务 × 策略」展开成作业列表，按有界并发池执行；结果**按输入顺序落位**
 * （不是完成顺序），所以界面上的明细行不会因为并发而乱序。
 * 取消是软取消：停止派发新作业，在途作业在当前步返回后停止并清理会话；
 * 没开始的作业如实记成 `canceled: true`。
 */
export const evaluateTaskSuite = async (
  input: EvaluateTaskSuiteInput,
): Promise<GymEvalEvaluation> => {
  const startedAt = Date.now()
  const policies = [...new Set(input.policies)]
  const jobs: Array<{ task: GymTask; policyId: GymEvalPolicyId }> = []
  for (const task of input.suite.tasks) {
    for (const policyId of policies) jobs.push({ task, policyId })
  }
  const total = jobs.length
  const results = new Array<GymEvalRunResult | undefined>(total)
  let completed = 0

  const report = (task: GymTask | null, policyId: GymEvalPolicyId | null): void => {
    input.onProgress?.({
      completed,
      total,
      currentTaskName: task?.name ?? '',
      currentPolicyId: policyId,
    })
  }

  report(null, null)

  const concurrency = resolveGymEvalConcurrency(input.concurrency)
  let cursor = 0

  const worker = async (): Promise<void> => {
    while (true) {
      if (input.signal?.aborted) return
      const index = cursor
      cursor += 1
      if (index >= total) return

      const job = jobs[index]
      report(job.task, job.policyId)

      // 派发前刚好被取消：这一条算「未开始」，不进后端
      if (input.signal?.aborted) {
        const canceled = canceledResult(job.task, job.policyId)
        results[index] = canceled
        completed += 1
        input.onResult?.(canceled)
        report(null, null)
        continue
      }

      const result = await runSingle(job.task, job.policyId, input.ownerToken, {
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.llm ? { llm: input.llm } : {}),
      })
      results[index] = result
      completed += 1
      input.onResult?.(result)
      report(null, null)
    }
  }

  const workerCount = Math.min(concurrency, total)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  // 竞态兜底：任何没有落位的作业都按取消处理（正常路径不会走到）
  for (let index = 0; index < total; index += 1) {
    if (!results[index]) {
      const job = jobs[index]
      const canceled = canceledResult(job.task, job.policyId)
      results[index] = canceled
      input.onResult?.(canceled)
    }
  }

  const finalResults = results as GymEvalRunResult[]

  return {
    results: finalResults,
    summary: summarizeGymEvalResults(finalResults, policies),
    wallClockMs: Date.now() - startedAt,
  }
}
